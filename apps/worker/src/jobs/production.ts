import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { captionsFor } from "../../../../engines/cut/captions.ts";
import { audibleClips } from "../../../../engines/cut/mix.ts";
import { renderFilm } from "../../../../engines/cut/render.ts";
import { Stage } from "../../../../engines/cut/stage.ts";
import { drawStill, type StillLook } from "../../../../engines/cut/still.ts";
import { buildFilm, type Caption, type Film, filmFromCut, sourcesIn } from "../../../web/src/film/index.ts";
import type { DataOf, Entity, EntityOf } from "../../../web/src/protocol/index.ts";
import { type JobContext, JobError } from "../job.ts";
import { scriptThen } from "../script-then.ts";
import { lookFor, type Preset } from "./preset.ts";

type AssetData = DataOf<"asset">;

/** What the live film aims for. A cut brings its own target. */
const LIVE_LUFS = -16;
/** What Chromium opens and can't move. Anything else goes through its web copy, which holds one frame. */
const WEB_IMAGE = /^image\/(png|jpeg)$/;
/** In a file of one frame nothing moves, so these keep all their detail there. */
const STILL_IMAGE = /^image\/(png|jpeg|webp|avif)$/;
/** After this many edits during one render, the director is still busy with it. */
const ROUNDS = 5;
/** How long a clip that just turned silent may take to get its new copies. */
const PREPARING_MS = 300_000;

/** What was rendered is no longer what the project holds. */
export class Changed extends Error {}

/** A file whose copies are still being made. */
class Unprepared extends JobError {}

/** Starts over when something changes underneath, so what is stored is never out of date. */
export async function untilSettled<T>(ctx: JobContext, work: () => Promise<T>): Promise<T> {
  for (let round = 1; round <= ROUNDS; round++) {
    try {
      return await (round === 1 ? work() : oncePrepared(ctx, work));
    } catch (error) {
      if (!(error instanceof Changed)) throw error;
      ctx.progress(0, "Something in it changed. Rendering it again");
    }
  }
  throw new JobError("It kept changing while it rendered. Render it again when the edits are done.");
}

/** A clip that turned silent lost its copies, and the new ones are on their way. Nobody has to ask for this again. */
async function oncePrepared<T>(ctx: JobContext, work: () => Promise<T>): Promise<T> {
  for (const until = Date.now() + PREPARING_MS; ; ) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof Unprepared) || Date.now() > until) throw error;
      await sleep(500, undefined, { signal: ctx.signal });
    }
  }
}

/** One version of a film and everything needed to make files from it. */
export type Production = {
  film: Film;
  cut: EntityOf<"cut"> | undefined;
  assets: ReadonlyMap<string, AssetData>;
  captions: Caption[];
  targetLufs: number;
  /** The files somebody sees or hears in it. */
  used: readonly string[];
  /** Something in it is not cleared. */
  isTemp: boolean;
  /** Starts every file's name. */
  title: string;
  project: EntityOf<"project">;
  /** Everything the project holds. */
  entities: readonly Entity[];
  workspace: AssetData["workspace"];
  projectId: string;
};

/** Reads a cut, or the live film without one, as it is at this moment. */
export async function gather({ projectId, library, signal }: JobContext, cutId?: string): Promise<Production> {
  if (!projectId) throw new JobError("A render needs a project.");
  const entities = await library.project(projectId, signal);
  const assets = new Map(entities.flatMap((one) => (one.kind === "asset" ? [[one.id, one.data] as const] : [])));
  const project = entities.find((one): one is EntityOf<"project"> => one.id === projectId && one.kind === "project");
  const cut = entities.find((one): one is EntityOf<"cut"> => one.id === cutId && one.kind === "cut");
  if (!project) throw new JobError("That project isn't in ALM any more.");
  if (cutId && !cut) throw new JobError("That cut isn't in ALM any more.");
  if (cut) refuseUnprepared(cut, assets);
  const film = withoutSilenced(cut ? filmFromCut(cut, entities) : buildFilm(entities, { projectId }), assets);
  if (film.frames < 1) throw new JobError("This cut is empty. Put a scene in it first.");

  const used = assetsUsed(film);
  const claims = claimsOn(film, used, assets);
  const blocked = claims.filter(({ rights }) => rights === "blocked").map(({ name }) => name);
  if (blocked.length) throw new JobError(`${blocked.join(", ")} can't be used, so this can't be rendered. Swap it for something else.`);
  const script = cut && !cut.data.captions ? await scriptThen(cut, entities, library, signal) : undefined;
  return {
    film, cut, assets, projectId, project, entities, used,
    captions: captionsFor(film, script),
    targetLufs: cut?.data.mix.targetLufs ?? LIVE_LUFS,
    isTemp: claims.some(({ rights }) => rights !== "cleared"),
    title: `${project.data.title} ${cut?.data.name ?? "live"}`,
    workspace: project.data.workspace,
  };
}

/** Renders one version of it to an MP4. */
export async function renderTo(ctx: JobContext, production: Production, preset: Preset, target: string): Promise<void> {
  const { film, targetLufs, captions, isTemp } = production;
  await inTurn(ctx, production, async () => {
    await using stage = new Stage(undefined, ctx.signal);
    await renderFilm(
      {
        film,
        targetLufs,
        look: lookFor(film, preset),
        notice: isTemp && preset.quality === "review" ? "TEMP · RIGHTS NOT CLEARED" : undefined,
        captions: preset.burnCaptions ? captions : undefined,
      },
      target,
      {
        stage, sections: ctx.sections, workFolder: ctx.folder, signal: ctx.signal, progress: ctx.progress,
        fetch: (id) => fetchAsset(ctx, production, id),
      },
    );
  });
}

/** Draws its first picture, with the words on it, as a file that never moves. Returns the lines nobody can read in it. */
export async function drawTo(ctx: JobContext, production: Production, look: StillLook, target: string): Promise<string[]> {
  let unread: string[] = [];
  await inTurn(ctx, production, async () => {
    await using stage = new Stage(undefined, ctx.signal);
    unread = await drawStill(production.film, look, target, { stage, signal: ctx.signal, fetch: (id) => fetchAsset(ctx, production, id, STILL_IMAGE) });
  });
  return unread;
}

/** Stores a finished file beside the project's others. `name` follows the film's title. */
export async function store(
  ctx: JobContext,
  production: Production,
  path: string,
  { name, title = production.title, mime, isWordsOnly = false }: { name: string; title?: string; mime: string; isWordsOnly?: boolean },
): Promise<string> {
  const { workspace, projectId, isTemp } = production;
  await refuseSilenced(ctx, production);
  const rights = isTemp && !isWordsOnly ? "temp" : "cleared";
  const facts = { name: `${title}${name}`, mime, workspace, projectId, rights, origin: "render", madeFrom: sourcesOf(production) } as const;
  return ctx.files.upload(path, facts, ctx);
}

/** Everything a film shows, plays and is about, so rules for those hold for the finished file too. */
function sourcesOf({ film, used, entities }: Production): string[] {
  return [...new Set([...used, ...sourcesIn(entities, new Set(film.scenes.map(({ id }) => id)))])];
}

/** A clip may turn silent-only while its sound is already in the mix. Then that sound must not be stored. */
async function refuseSilenced({ library, signal }: JobContext, { used, assets, projectId }: Production): Promise<void> {
  const now = await library.project(projectId, signal);
  const isSilenced = now.some(({ id, kind, data }) => kind === "asset" && data.silentOnly && used.includes(id) && !assets.get(id)?.silentOnly);
  if (isSilenced) throw new Changed();
}

/**
 * Work that reads the film's files. The file of a clip that turns silent-only meanwhile is gone from here,
 * and whatever that breaks is a reason to start over.
 */
export async function withItsFiles<T>(ctx: JobContext, production: Production, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    ctx.signal.throwIfAborted();
    await refuseSilenced(ctx, production);
    throw error;
  }
}

/** Brings one of its files here. */
export async function fetchAsset(ctx: JobContext, { assets }: Pick<Production, "assets">, id: string, opens = WEB_IMAGE): Promise<{ path: string; mime: string }> {
  const asset = assets.get(id);
  if (!asset) throw new JobError("A file in this cut isn't in ALM any more.");
  const isImage = asset.media === "image";
  if (asset.media === "audio" && asset.derived.proxy) {
    // Only a sound that few tools can read has one.
    return { path: await ctx.files.download(asset.derived.proxy, "audio/mp4", ctx.signal), mime: "audio/mp4" };
  }
  if (!asset.silentOnly && (!isImage || opens.test(asset.mime))) {
    return { path: await ctx.files.download(asset.sha256, asset.mime, ctx.signal), mime: asset.mime };
  }
  if (!asset.derived.proxy) throw unprepared(asset);
  const mime = isImage ? "image/webp" : "video/mp4";
  return { path: await ctx.files.download(asset.derived.proxy, mime, ctx.signal), mime };
}

/** A name for a file in the job's folder. Two of the same kind don't meet. */
export function placeFor({ folder }: JobContext, name: string): string {
  return join(folder, name.replace(/[^\w.+-]+/g, "-"));
}

let last: Promise<unknown> = Promise.resolve();

/** A render and an export may both be running, but only one of them draws at a time. */
export async function inTurn(ctx: JobContext, production: Production, work: () => Promise<void>): Promise<void> {
  const before = last;
  const mine = Promise.withResolvers<void>();
  last = mine.promise;
  try {
    await before;
    ctx.signal.throwIfAborted();
    await withItsFiles(ctx, production, work);
  } finally {
    mine.resolve();
  }
}

/** The film shows a card where a file is missing. A file that is only late is worth waiting for. */
function refuseUnprepared(cut: EntityOf<"cut">, assets: ReadonlyMap<string, AssetData>): void {
  for (const section of cut.data.sections) {
    const asset = section.type === "card" ? undefined : assets.get(section.assetId);
    if (asset?.silentOnly && !asset.derived.proxy) throw unprepared(asset);
  }
}

function unprepared(asset: AssetData): Unprepared {
  return new Unprepared(`${asset.name} is still being prepared. Try again in a moment.`);
}

/** Nothing plays the sound of a silent-only clip, even if a mix points at one. */
function withoutSilenced(film: Film, assets: ReadonlyMap<string, AssetData>): Film {
  return { ...film, sounds: film.sounds.filter(({ assetId }) => !assets.get(assetId)?.silentOnly) };
}

/** Who says what about the files in a film. A score has rights of its own, and the stricter word counts. */
function claimsOn(film: Film, used: readonly string[], assets: ReadonlyMap<string, AssetData>): Pick<AssetData, "name" | "rights">[] {
  const score = film.scores.find(({ id }) => id === film.activeScoreId);
  return [...used.flatMap((id) => assets.get(id) ?? []), ...(score && used.includes(score.assetId) ? [score] : [])];
}

function assetsUsed(film: Film): string[] {
  const pictures = film.segments.flatMap(({ picture }) => (picture.type === "card" ? [picture.background, picture.logo, picture.font] : [picture.assetId]));
  const sounds = audibleClips(film).map(({ assetId }) => assetId);
  // Its typefaces need clear rights like any picture.
  const faces = [film.look?.head, film.look?.small, film.look?.read].map((face) => face?.assetId);
  return [...new Set([...pictures, ...sounds, ...faces])].filter((id) => id !== undefined);
}
