import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { ffmpeg } from "../../../../engines/tool.ts";
import { coveredBeats, peopleIn } from "../../../web/src/production/read.ts";
import type { InspectCode, InspectFinding, InspectFix } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError, CantSee } from "../agents/types.ts";
import { Away } from "../http.ts";
import { type JobContext, JobError } from "../job.ts";
import { detail, log } from "../log.ts";
import { adapterFor, checkStays, getProvider, hasCapability, isLocalProvider } from "../providers/registry.ts";
import type { Reading } from "../reading.ts";
import { describePerson } from "../writers/brief.ts";
import type { Still } from "./film.ts";

/** A model on this machine can take its time with three pictures. */
const MINUTES = 6;
/** A small one can see less of a larger picture, and takes longer. */
const SIDE = 1024;
const MOST_WORDS = 240;
/** Each has to be loaded before it can say that it has no eyes. */
const MOST_MODELS = 6;

const answer = z.object({ findings: z.array(z.object({ kind: z.enum(["place", "cast", "unstyled", "other"]), isSerious: z.boolean(), what: z.string() })) });
const CODES = { place: "placeDrift", cast: "castDrift", unstyled: "unstyledBeat", other: "otherFlaw" } as const satisfies Record<string, InspectCode>;

/** One question: the picture it is about, whatever it is held against, and what to say about it when something is wrong. */
export type Look = {
  /** The same each time for the same thing. */
  id: string;
  name: string;
  pictures: readonly { is: string; assetId: string }[];
  words: string;
  about: Pick<InspectFinding, "sceneId" | "beatId" | "assetId">;
  fix?: InspectFix;
};

/** A still next to its frame in 3D and the first still of its set. */
export function lookAt(now: Reading, { scene, shot, assetId, number, stagingId, masterId }: Still, name: string, fix: InspectFix): Look {
  const { room } = scene.data.previs?.spec ?? {};
  const openings = (room?.openings ?? []).map(({ type, wall }) => `a ${type} in the ${wall} wall`);
  const isStaged = stagingId !== undefined;
  const lines = coveredBeats(now, shot).flatMap(({ data }) => data.action.trim() || []);
  return {
    id: shot.id, name, fix,
    pictures: [{ is: `The still to check, Still ${number}`, assetId }, ...(stagingId ? [{ is: "The 3D staging of this very frame", assetId: stagingId }] : []), ...(masterId ? [{ is: "Still 1, the first still of the set", assetId: masterId }] : [])],
    words: page(
      part("The scene", [scene.data.action, ...lines, shot.data.prompt].filter((text) => text.trim())),
      part("Who is in it", peopleIn(now, shot).map(describePerson)),
      part("The room, as the staging has it", isStaged && room ? [`${openings.length > 0 ? `It has ${openings.join(", ")}` : "It has no window and no door"}, as seen from the front.`, room.wainscot ? "Its walls have panels along the bottom." : ""].filter(Boolean) : ""),
    ),
    about: { sceneId: scene.id, ...(shot.data.beatIds[0] !== undefined && { beatId: shot.data.beatIds[0] }), assetId },
  };
}

type Seen = { findings: InspectFinding[]; lookedBy?: string };
type Options = { provider: string; question: string | undefined; folder: string; progress: (fraction: number) => void };

/**
 * Has a model on this machine look at them, one after the other. What it can't do never costs the director what was
 * measured: then there is one more finding, which says why nobody looked and what to do about it.
 */
export async function lookWith(ctx: JobContext, looks: readonly Look[], { provider, question, folder, progress }: Options): Promise<Seen> {
  // ALM let nobody else through, and this is the last door before a picture goes anywhere.
  checkStays(provider);
  if (!isLocalProvider(provider) || !hasCapability(provider, "images")) throw new JobError(`${getProvider(provider)?.label ?? provider} isn't a model on this computer that can look at pictures, so it was shown nothing.`);
  const findings: InspectFinding[] = [];
  let lookedBy: string | undefined;
  let done = 0;
  try {
    const role = await readRole("inspect");
    const models = looks.length > 0 ? await modelsAt(provider, ctx.signal) : [];
    for (const look of looks) {
      progress(done / looks.length);
      const own = join(folder, look.id);
      await mkdir(own, { recursive: true });
      const images = await bringAll(ctx, look, own);
      if (!images) {
        findings.push({ id: `unreadable/${look.id}/seen`, code: "unreadable", severity: "warn", message: `A picture that ${look.name} is held against can’t be opened, so nobody compared them.`, ...look.about });
        done++;
        continue;
      }
      const prompt = page(look.words, part("The pictures, in order", look.pictures.map(({ is }, index) => `${index + 1}. ${is}`)), part("What the director wants to know", question ?? ""));
      const { said, model } = await firstWithEyes(models, (model) => askFor({ model: { provider, model, effort: "medium" }, role, prompt, images, shape: answer }, { folder: own, signal: ctx.signal, minutes: MINUTES }));
      lookedBy = model;
      done++;
      said.findings.forEach(({ kind, isSerious, what }, index) => {
        const words = what.trim().slice(0, MOST_WORDS);
        if (!words) return;
        findings.push({ id: `${CODES[kind]}/${look.id}/seen/${index}`, code: CODES[kind], severity: isSerious ? "warn" : "info", message: `${look.name}: ${/[.!?]$/.test(words) ? words : `${words}.`}`, ...look.about, ...(look.fix && { fix: look.fix }) });
      });
    }
  } catch (error) {
    ctx.signal.throwIfAborted();
    if (!(error instanceof AgentError)) throw error;
    log("a model on this machine couldn't look at the stills", { job: ctx.jobId, provider, done, error: detail(error) });
    const left = looks.length - done;
    const rest = done === 0 ? "So the stills were only measured." : `So ${left} of ${looks.length} were only measured.`;
    findings.push({ id: "notLookedAt", code: "notLookedAt", severity: "info", message: `${error.message} ${rest}` });
  }
  return { findings, ...(lookedBy !== undefined && { lookedBy }) };
}

/** What the director has installed there, in the order the program lists it. */
async function modelsAt(provider: string, signal: AbortSignal): Promise<string[]> {
  const { models } = await adapterFor(provider);
  const installed = (await models?.installed?.(signal)) ?? [];
  if (installed.length === 0) throw new AgentError("signIn", `${getProvider(provider)?.label ?? provider} has no model yet. Download one there that can look at pictures, such as a vision model.`);
  return installed.slice(0, MOST_MODELS);
}

/** Only asking shows which of them can look at pictures. One that can't is not asked again. */
async function firstWithEyes<T>(models: string[], ask: (model: string) => Promise<T>): Promise<{ said: T; model: string }> {
  for (;;) {
    const [model] = models;
    if (model === undefined) throw new AgentError("broken", "No model here can look at pictures.");
    try {
      return { said: await ask(model), model };
    } catch (error) {
      if (!(error instanceof CantSee) || models.length === 1) throw error;
      models.shift();
    }
  }
}

/** All the pictures of one question, or nothing when one of them can't be opened. The next question has pictures of its own. */
async function bringAll(ctx: JobContext, { id, pictures }: Look, folder: string): Promise<string[] | undefined> {
  const ends = await Promise.allSettled(pictures.map(({ assetId }, index) => bring(ctx, assetId, join(folder, `${index + 1}.jpg`))));
  ctx.signal.throwIfAborted();
  const broken = ends.find((one) => one.status === "rejected");
  if (!broken) return ends.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
  if (broken.reason instanceof Away) throw broken.reason;
  log("a picture can't be shown to a model", { job: ctx.jobId, look: id, error: detail(broken.reason) });
  return undefined;
}

/** A small copy of a picture for the model. */
async function bring({ library, files, signal }: JobContext, assetId: string, path: string): Promise<string> {
  const asset = (await library.find("asset", assetId, null, signal))?.data;
  if (asset?.media !== "image") throw new JobError("A picture that this is about isn't in ALM any more. Check it again.");
  const file = asset.derived.proxy ? await files.download(asset.derived.proxy, "image/webp", signal) : await files.download(asset.sha256, asset.mime, signal);
  await ffmpeg(["-i", file, "-vf", `scale='min(${SIDE},iw)':-2`, "-frames:v", "1", "-q:v", "4", path], { signal });
  return path;
}
