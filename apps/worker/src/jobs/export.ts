import * as z from "zod/mini";
import { makePoster } from "../../../../engines/media/stills.ts";
import { toVtt } from "../../../../engines/cut/captions.ts";
import { renderStems } from "../../../../engines/cut/stems.ts";
import { unreadLine } from "../../../web/src/images/names.ts";
import { TEXTS } from "../../../web/src/player/cards/design.ts";
import { exportProblems } from "../../../web/src/protocol/index.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { storeCaptions } from "./captions.ts";
import { fileName, filmName } from "./file-name.ts";
import { guestPage, writeZip } from "./page.ts";
import { parsePicture, parsePreset, PICTURE_FILES, type PictureLook, type Preset } from "./preset.ts";
import { drawTo, fetchAsset, gather, placeFor, type Production, renderTo, store, untilSettled, withItsFiles } from "./production.ts";

const POSTER_SIZE = 3840;
const EXTRAS = ["captions", "stems", "poster", "page"] as const;
type Extra = (typeof EXTRAS)[number];
type Item = { name: string } & ({ extra: Extra; frame?: number } | { preset: Preset } | { picture: PictureLook });

/** Makes every file somebody asked for, all from the same version of a cut. */
export const exportCut = defineJob({
  type: "export",
  slots: 1,
  input: z.object({
    cutId: z.string(),
    /** Which version of the cut the files are for. */
    rev: z.optional(z.number()),
    presets: z.array(z.string()).check(z.minLength(1)),
    audience: z.enum(["private", "public"]),
  }),
  /** `warnings` are sentences about the files, for whoever asked. */
  result: z.object({ assetIds: z.array(z.string()), warnings: z.optional(z.array(z.string())) }),
  async run(ctx, { cutId, rev, presets, audience }) {
    const items = [...new Set(presets)].map(readItem);
    if (audience === "private" && items.some((item) => "extra" in item && item.extra === "page")) throw new JobError("A guest page leaves the studio, so it can't be for private review.");
    await checkMayLeave(ctx, cutId, audience);
    return untilSettled(ctx, async () => {
      ctx.progress(0, "Gathering the film");
      const production = await gather(ctx, cutId);
      // A file that says it shows one version must not show another.
      if (rev !== undefined && production.cut?.rev !== rev) throw new JobError("This changed while its file was being made. Make it again.");
      const assetIds: string[] = [];
      const warnings: string[] = [];
      const warn = (line: string) => warnings.push(line);
      for (const [index, item] of items.entries()) {
        const progress: JobContext["progress"] = (fraction = 0, message) =>
          ctx.progress((index + fraction) / items.length, message && `${item.name}: ${message}`);
        progress(0, "Starting");
        assetIds.push(...(await make({ ...ctx, progress }, production, item, warn)));
      }
      if (assetIds.length === 0) throw new JobError("There is nothing to export. This cut has no words and no sound.");
      return { assetIds, ...(warnings.length > 0 && { warnings }) };
    });
  },
});

function readItem(name: string): Item {
  const [, still, chosen] = /^(poster|page)@(\d+)$/.exec(name) ?? [];
  if (still === "poster" || still === "page") return { name: still, extra: still, frame: Number(chosen) };
  const extra = EXTRAS.find((one) => one === name);
  const picture = parsePicture(name);
  if (picture) return { name, picture };
  return extra ? { name, extra } : { name, preset: parsePreset(name) };
}

/** The API decides what may go public, and its sentences are the refusal. */
async function checkMayLeave({ http, signal }: JobContext, cutId: string, audience: "private" | "public"): Promise<void> {
  const call = { method: "POST" as const, json: { cutId, audience }, signal };
  const { problems } = await http.json(exportProblems, "/api/exports/check", call);
  if (problems.length > 0) throw new JobError([...new Set(problems.map(({ message }) => message))].join(" "));
}

async function make(ctx: JobContext, production: Production, item: Item, warn: (line: string) => void): Promise<string[]> {
  if ("preset" in item) return [await storeFilm(ctx, production, item.name, item.preset)];
  if ("picture" in item) return [await storePicture(ctx, production, item.name, item.picture, warn)];
  if (item.extra === "captions") {
    const captions = await storeCaptions(ctx, production);
    return captions ? [captions.srt, captions.vtt] : [];
  }
  if (item.extra === "page") return [await storePage(ctx, production, item.frame)];
  return item.extra === "stems" ? storeStems(ctx, production) : [await storePoster(ctx, production, item.frame)];
}

async function storeFilm(ctx: JobContext, production: Production, name: string, preset: Preset): Promise<string> {
  const path = placeFor(ctx, `${name}.mp4`);
  await renderTo(ctx, production, preset, path);
  return store(ctx, production, path, { title: "", name: filmName(production, preset), mime: "video/mp4" });
}

async function storePicture(ctx: JobContext, production: Production, name: string, look: PictureLook, warn: (line: string) => void): Promise<string> {
  const { width = production.film.width, height = production.film.height, file } = look;
  const path = placeFor(ctx, `${name}.${file}`);
  const unread = await drawTo(ctx, production, { width, height, file }, path);
  const lines = TEXTS.filter((slot) => unread.includes(slot));
  if (lines.length > 0) warn(`${name}: ${unreadLine(lines)}`);
  return store(ctx, production, path, { name: ` ${width}x${height}.${file}`, mime: PICTURE_FILES[file] });
}

async function storeStems(ctx: JobContext, production: Production): Promise<string[]> {
  const { film, targetLufs } = production;
  const fileOf = async (id: string): Promise<string> => (await fetchAsset(ctx, production, id)).path;
  const stems = await withItsFiles(ctx, production, () => renderStems(film, targetLufs, ctx.folder, fileOf, { signal: ctx.signal }));
  return Promise.all(stems.map(({ stem, path }) => store(ctx, production, path, { title: "", name: fileName(production, [stem], "flac"), mime: "audio/flac" })));
}

/**
 * A page that plays the film to a guest, as a ZIP to put wherever the director decides. Only an approved cut
 * gets one, because it is the version he would show.
 */
async function storePage(ctx: JobContext, production: Production, frame: number | undefined): Promise<string> {
  const { film, cut, project, captions } = production;
  if (cut?.data.status !== "approved") throw new JobError("Approve this cut first. A guest page only shows a finished one.");
  const [picture, poster, target] = [placeFor(ctx, "page-film.mp4"), placeFor(ctx, "page-poster.jpg"), placeFor(ctx, "page.zip")];
  await renderTo(ctx, production, { quality: "review", burnCaptions: false }, picture);
  await makePoster(picture, poster, { size: POSTER_SIZE, ...(frame !== undefined && { frame: Math.min(frame, film.frames - 1) }), signal: ctx.signal });
  await writeZip(target, [
    { name: "index.html", text: guestPage({ title: project.data.title.trim() || "Untitled", width: film.width, height: film.height, captions: captions.length > 0 ? toVtt(captions, film.fps) : undefined }) },
    { name: "film.mp4", path: picture },
    { name: "poster.jpg", path: poster },
  ]);
  return store(ctx, production, target, { title: "", name: fileName(production, ["guest page"], "zip"), mime: "application/zip" });
}

/** Taken from the master, whose sections are kept, so with a master in the same export it is quick. */
async function storePoster(ctx: JobContext, production: Production, frame: number | undefined): Promise<string> {
  const film = placeFor(ctx, "poster-film.mp4");
  await renderTo(ctx, production, { quality: "master", burnCaptions: false }, film);
  const path = placeFor(ctx, "poster.jpg");
  await makePoster(film, path, { size: POSTER_SIZE, frame: frame && Math.min(frame, production.film.frames - 1), signal: ctx.signal });
  return store(ctx, production, path, { title: "", name: fileName(production, ["poster"], "jpg"), mime: "image/jpeg" });
}
