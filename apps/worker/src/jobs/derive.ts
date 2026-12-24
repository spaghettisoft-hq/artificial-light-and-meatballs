import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { measurePeaks } from "../../../../engines/media/peaks.ts";
import { type Probe, probe } from "../../../../engines/media/probe.ts";
import { makeProxy } from "../../../../engines/media/proxy.ts";
import { drawSvg } from "../../../../engines/media/drawing.ts";
import { convertCaf, copySound, isCaf } from "../../../../engines/media/sound.ts";
import { convertHeic } from "../../../../engines/media/photo.ts";
import { makePoster, makeStrip, makeWebImage } from "../../../../engines/media/stills.ts";
import { CantRead, ToolError } from "../../../../engines/tool.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { LIGHT_SLOTS } from "../config.ts";
import { Refused } from "../http.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";

type Facts = { width?: number; height?: number; frames?: number; fps?: number; durationMs?: number };
type Copies = Partial<Record<keyof DataOf<"asset">["derived"], { path: string; mime: string }>>;
type Made = { facts: Facts; copies: Copies };

/** Learns what a file is, and makes the small copies the app shows instead of it. */
export const derive = defineJob({
  type: "derive",
  slots: LIGHT_SLOTS,
  input: z.object({ assetId: z.string() }),
  result: z.object({ made: z.array(z.string()) }),
  async run(ctx, { assetId }) {
    const find = () => ctx.library.find("asset", assetId, null, ctx.signal);
    const asset = await find();
    if (!asset || asset.data.media === "document") return { made: [] };
    const { silentOnly, name, workspace } = asset.data;
    const made = await make(ctx, asset).catch((error: unknown) => ({ error }));
    // When a clip turns silent-only the API queues a new job for it, so this one has nothing to add.
    if ((await find())?.data.silentOnly !== silentOnly) return { made: [] };
    if ("error" in made) {
      if (!(made.error instanceof ToolError)) throw made.error;
      if (made.error instanceof CantRead) throw new JobError(made.error.message, { cause: made.error });
      throw new JobError(`ALM can't read ${name}. Export it again and add the new file.`, { cause: made.error });
    }
    const copies = await storeCopies(ctx, assetId, made.copies, { workspace, projectId: asset.projectId, silentOnly });
    const isPlaced =
      copies &&
      (await ctx.writes.edit("derive", asset, `Prepared ${name}`, (now) =>
        // `silentOnly` goes back unchanged, so the API refuses if it changes before this lands. The
        // copies replace all earlier ones, so peaks don't outlive the sound.
        now.silentOnly === silentOnly ? { ...made.facts, silentOnly, derived: copies } : undefined,
      ));
    return { made: isPlaced ? Object.keys(copies) : [] };
  },
});

type Hashes = DataOf<"asset">["derived"];

/** The hash of each stored copy. Nothing when the clip turned silent-only first, so the API refused them. */
async function storeCopies(
  ctx: JobContext,
  assetId: string,
  copies: Copies,
  facts: Pick<DataOf<"asset">, "workspace" | "silentOnly"> & { projectId: string | null },
): Promise<Hashes | undefined> {
  try {
    const stored = await Promise.all(
      Object.entries(copies).map(async ([use, { path, mime }]) => [use, await ctx.files.uploadCopy(path, assetId, { ...facts, mime }, ctx)] as const),
    );
    return Object.fromEntries(stored);
  } catch (error) {
    if (error instanceof Refused && error.code === "silent_only") return undefined;
    throw error;
  }
}

async function make(ctx: JobContext, asset: EntityOf<"asset">): Promise<Made> {
  const { sha256, mime, media, silentOnly } = asset.data;
  let source = join(ctx.folder, "original");
  if (silentOnly) await ctx.files.downloadPrivate(sha256, source, ctx.lease, ctx.signal);
  else source = await ctx.files.download(sha256, mime, ctx.signal);
  if (media === "image") return /^image\/svg/.test(mime) ? makeDrawing(ctx, source) : makeImage(ctx, source, mime);
  if (media === "audio" && (await isCaf(source))) return makeCaf(ctx, source, silentOnly);
  const found = await probe(source, ctx);
  if (media === "video" && found.picture) return makeVideo(ctx, source, found, silentOnly);
  if (!found.hasSound) throw new JobError(`There is no picture or sound in ${asset.data.name}.`);
  const facts = { ...(found.durationMs && { durationMs: found.durationMs }) };
  return { facts, copies: silentOnly ? {} : await peaksOf(ctx, source) };
}

async function makeVideo(ctx: JobContext, source: string, found: Probe, silent: boolean): Promise<Made> {
  const { picture } = found;
  if (!picture) throw new Error("Only a file with a picture gets here.");
  const { signal, folder } = ctx;
  const proxy = join(folder, "proxy.mp4");
  const poster = join(folder, "poster.jpg");
  const strip = join(folder, "strip.jpg");
  const sound = join(folder, "sound.m4a");
  // Nothing is ever made from the sound of a silent-only clip.
  const isHeard = found.hasSound && !silent;
  const [{ frames }, peaks] = await Promise.all([
    makeProxy(source, proxy, picture, { silent, signal }),
    isHeard ? peaksOf(ctx, source) : {},
  ]);
  if (frames === 0) throw new JobError("That video has no frames in it.");
  const { width, height, fps } = picture;
  // These come from the proxy, which is quicker to read and already silent if it has to be.
  await Promise.all([
    makePoster(proxy, poster, { signal }),
    makeStrip(proxy, strip, { frames, fps, width, height }, { signal }),
    isHeard && copySound(proxy, sound, { signal }),
  ]);
  return {
    facts: { width, height, fps, frames, durationMs: Math.round((frames * 1000) / fps) },
    copies: {
      proxy: { path: proxy, mime: "video/mp4" },
      poster: { path: poster, mime: "image/jpeg" },
      strip: { path: strip, mime: "image/jpeg" },
      ...peaks,
      ...(isHeard && { sound: { path: sound, mime: "audio/mp4" } }),
    },
  };
}

/** A drawing is a picture once it is drawn, and then the rest is the same. */
async function makeDrawing(ctx: JobContext, original: string): Promise<Made> {
  const drawn = join(ctx.folder, "drawing.png");
  const facts = await drawSvg(original, drawn, ctx.signal);
  const { copies } = await makeImage(ctx, drawn, "image/png");
  return { facts, copies };
}

/** An Apple sound gets a copy that everything can play. That copy is also what a render reads. */
async function makeCaf(ctx: JobContext, original: string, silent: boolean): Promise<Made> {
  const proxy = join(ctx.folder, "proxy.m4a");
  await convertCaf(original, proxy, ctx);
  const { durationMs } = await probe(proxy, ctx);
  const facts = { ...(durationMs && { durationMs }) };
  return { facts, copies: silent ? {} : { proxy: { path: proxy, mime: "audio/mp4" }, ...(await peaksOf(ctx, proxy)) } };
}

async function makeImage({ folder, signal }: JobContext, original: string, mime: string): Promise<Made> {
  let source = original;
  if (/^image\/hei[cf]/.test(mime)) {
    source = join(folder, "photo.png");
    await convertHeic(original, source, { signal });
  }
  const { picture } = await probe(source, { signal });
  if (!picture) throw new JobError("ALM can't read that picture. Export it as a PNG or JPEG.");
  const web = join(folder, "web.webp");
  const poster = join(folder, "poster.webp");
  await makeWebImage(source, { web, poster }, picture, { signal });
  return {
    facts: { width: picture.width, height: picture.height },
    copies: { proxy: { path: web, mime: "image/webp" }, poster: { path: poster, mime: "image/webp" } },
  };
}

async function peaksOf({ folder, signal }: JobContext, source: string): Promise<Copies> {
  const path = join(folder, "peaks.json");
  await writeFile(path, JSON.stringify(await measurePeaks(source, { signal })));
  return { peaks: { path, mime: "application/json" } };
}
