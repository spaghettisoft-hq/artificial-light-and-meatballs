import { mkdtemp, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Caption, Film, Segment, Span } from "../../apps/web/src/film/index.ts";
import { FileCache, keyOf } from "../cache.ts";
import { type PictureFacts, probe } from "../media/probe.ts";
import { countFrames } from "../media/proxy.ts";
import { rmWithRetry } from "../process.ts";
import { ffmpeg, run, tool } from "../tool.ts";
import { bytesOf, setLoudness } from "./loudness.ts";
import { audibleClips, mixFilm, SAMPLE_RATE } from "./mix.ts";
import type { PlacedOverlay } from "./page/api.ts";
import { encoderArgs, type Look, renderSection, type SourceFile } from "./section.ts";
import { type CardLook, cardLookOf, fontsIn } from "../../apps/web/src/player/cards/look.ts";
import type { FaceFile, Stage } from "./stage.ts";

/** Raise this when the way sections or sound are made changes, so old ones are not reused. */
const ENGINE = 2;
const AT_ONCE = 4;

export type RenderRequest = {
  film: Film;
  look: Look;
  targetLufs: number;
  /** Words for the corner of every frame, such as a warning about rights. */
  notice?: string | undefined;
  /** Burns these in. A sidecar file needs nothing from here. */
  captions?: readonly Caption[] | undefined;
};

export type RenderTools = {
  stage: Stage;
  /** Brings an asset's file here and says what it is. */
  fetch: (assetId: string) => Promise<{ path: string; mime: string }>;
  sections: FileCache;
  /** For files that go away afterwards. */
  workFolder: string;
  signal?: AbortSignal;
  progress?: (fraction: number, message: string) => void;
};

export type RenderResult = {
  frames: number;
  sections: { id: string; at: number; frames: number; reused: boolean }[];
};

/** Renders any film to an MP4 with exactly its frames. Unchanged sections come from the cache. */
export async function renderFilm(request: RenderRequest, target: string, tools: RenderTools): Promise<RenderResult> {
  const { film, look } = request;
  if (film.frames < 1) throw new Error("There is nothing in this cut yet.");
  const folder = await mkdtemp(join(tools.workFolder, "render-"));
  // One failure stops the sections beside it.
  const failed = new AbortController();
  const signal = tools.signal ? AbortSignal.any([tools.signal, failed.signal]) : failed.signal;
  const probes = new Map<string, Promise<PictureFacts | undefined>>();
  try {
    const sections: RenderResult["sections"] = [];
    const paths: string[] = [];
    let done = 0;
    const words = cardLookOf(film);
    const faces = await facesOf(film, tools);
    const picture = eachAtOnce(film.segments, AT_ONCE, async (segment, index) => {
      const source = await sourceOf(film, segment, tools, probes, signal);
      const logo = await logoOf(film, segment, tools);
      const font = await fontOf(film, segment, tools);
      const overlays = overlaysFor(segment, request);
      const name = `${await sectionKey(film, segment, look, source, logo, font, overlays, words, tools.stage)}.mp4`;
      const reused = await tools.sections.has(name);
      paths[index] = await tools.sections.get(name, (path) =>
        renderSection({ segment, look, source, logo, font, overlays, words, faces }, path, { stage: tools.stage, signal }),
      );
      sections[index] = { id: segment.id, at: segment.at, frames: segment.frames, reused };
      done += segment.frames;
      tools.progress?.((done / film.frames) * 0.95, `Rendered ${sections.filter(Boolean).length} of ${film.segments.length} sections`);
    });
    const [, sound] = await Promise.all([picture, renderSound(request, tools, signal)]).catch((error: unknown) => {
      failed.abort(error);
      throw error;
    });
    tools.progress?.(0.96, "Joining");
    await joinSections(paths, sound, target, folder, look, signal);
    const frames = await countFrames(target, { signal });
    if (frames !== film.frames) throw new Error(`The film came out ${frames} frames long instead of ${film.frames}.`);
    return { frames, sections };
  } finally {
    await rmWithRetry(folder, { recursive: true });
  }
}

export async function logoOf(film: Film, { picture }: Segment, tools: Pick<RenderTools, "fetch">): Promise<SourceFile | undefined> {
  return picture.type === "card" && picture.logo && film.media[picture.logo] ? tools.fetch(picture.logo) : undefined;
}

/** The brand's typefaces, which its cards, signs and captions ask for by name. */
export const facesOf = (film: Film, tools: Pick<RenderTools, "fetch">): Promise<FaceFile[]> =>
  Promise.all(fontsIn(film).map(async ({ family, assetId }) => ({ family, file: await tools.fetch(assetId) })));

export async function fontOf(film: Film, { picture }: Segment, tools: Pick<RenderTools, "fetch">): Promise<SourceFile | undefined> {
  return picture.type === "card" && picture.font && film.media[picture.font] ? tools.fetch(picture.font) : undefined;
}

export async function sourceOf(
  film: Film,
  { picture }: Segment,
  tools: Pick<RenderTools, "fetch">,
  probes: Map<string, Promise<PictureFacts | undefined>>,
  signal: AbortSignal,
): Promise<SourceFile | undefined> {
  if (picture.type === "card") {
    const { background } = picture;
    // A colour has no file, and neither does a picture that was deleted.
    return background && film.media[background] ? tools.fetch(background) : undefined;
  }
  const file = await tools.fetch(picture.assetId);
  if (picture.type === "still") return file;
  let facts = probes.get(picture.assetId);
  if (!facts) {
    facts = probe(file.path, { signal }).then((found) => found.picture);
    probes.set(picture.assetId, facts);
  }
  return { ...file, picture: await facts };
}

/** Signs, captions and a notice, at their places inside one section. */
export function overlaysFor({ at, frames, picture }: Segment, { film, notice, captions = [] }: Pick<RenderRequest, "film" | "notice" | "captions">): PlacedOverlay[] {
  const inside = (span: Span): { from: number; to: number } | undefined =>
    // `from` may be before the section, because a sign keeps moving in across a cut.
    span.at < at + frames && span.at + span.frames > at
      ? { from: span.at - at, to: Math.min(frames, span.at + span.frames - at) }
      : undefined;
  const signs = film.overlays.flatMap(({ template, text, ...span }): PlacedOverlay[] => {
    const place = inside(span);
    return place ? [{ type: "sign", template, text, ...place }] : [];
  });
  // A card already shows its own words.
  const spoken = picture.type === "card" ? [] : captions;
  const lines = spoken.flatMap(({ text, ...span }): PlacedOverlay[] => {
    const place = inside(span);
    return place ? [{ type: "caption", text, ...place }] : [];
  });
  return [...signs, ...lines, ...(notice ? [{ type: "notice" as const, text: notice, from: 0, to: frames }] : [])];
}

/** Everything that decides how a section looks. Its place in the film does not. */
async function sectionKey(
  film: Film,
  { picture, frames }: Segment,
  look: Look,
  source: SourceFile | undefined,
  logo: SourceFile | undefined,
  font: SourceFile | undefined,
  overlays: readonly PlacedOverlay[],
  words: CardLook | undefined,
  stage: Stage,
): Promise<string> {
  const { type: _type, ...rest } = picture;
  const assetId = picture.type === "card" ? picture.background : picture.assetId;
  const drawn = picture.type !== "video" || overlays.length > 0;
  const effects = assetId && film.media[assetId]?.fxStackHash;
  return keyOf([
    ENGINE,
    await ffmpegVersion(),
    drawn && (await stage.version()),
    encoderArgs(look),
    look.width,
    look.height,
    frames,
    picture.type,
    { ...rest, assetId: assetId && (film.media[assetId]?.sha256 ?? assetId) },
    source && basename(source.path),
    logo && basename(logo.path),
    font && basename(font.path),
    source?.picture,
    overlays,
    // The faces are named after what is in their files.
    ...(drawn && words ? [words] : []),
    // Other effects are another section, and only that one is made again.
    ...(effects ? [{ effects }] : []),
  ]);
}

/** The finished sound, kept by everything that decides it, so a new title doesn't mix again. */
async function renderSound(request: RenderRequest, tools: RenderTools, signal: AbortSignal): Promise<string> {
  const { film, look, targetLufs } = request;
  const clips = audibleClips(film);
  const named = clips.map((clip) => ({ ...clip, assetId: film.media[clip.assetId]?.sha256 }));
  const ducking = clips.some((clip) => clip.ducked) ? [film.ducks, film.duckDb, ...(film.stops ?? [])] : [];
  const rate = look.quality === "master" ? "320k" : "224k";
  const key = keyOf([ENGINE, await ffmpegVersion(), "sound", film.frames, film.fps, named, ducking, targetLufs, rate]);
  return tools.sections.get(`${key}.m4a`, async (path) => {
    const mixed = await mixFilm(film, clips, async (id) => (await tools.fetch(id)).path, { signal });
    const sound = await setLoudness(mixed, targetLufs, { signal });
    const raw = ["-f", "f32le", "-ar", String(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0"];
    await ffmpeg([...raw, "-c:a", "aac", "-b:a", rate, path], { signal, feed: (write) => write(bytesOf(sound)) });
  });
}

/**
 * What FFmpeg's `concat` reads. Everything between single quotes stands for itself, so only a quote needs care. With
 * forward slashes a Windows path means the same, and can't be taken for an escape. A line break is refused, because
 * FFmpeg ends an entry there and would read what follows as an order of its own.
 */
export function concatList(paths: readonly string[], platform: NodeJS.Platform = process.platform): string {
  if (paths.some((path) => /[\r\n]/.test(path))) throw new Error("FFmpeg can't join files with a line break in their path.");
  const plain = (path: string): string => (platform === "win32" ? path.replaceAll("\\", "/") : path);
  return paths.map((path) => `file '${plain(path).replaceAll("'", "'\\''")}'\n`).join("");
}

/** Copies the sections one after another. Nothing is encoded again, so nothing else can change. */
async function joinSections(paths: readonly string[], sound: string, target: string, folder: string, look: Look, signal: AbortSignal): Promise<void> {
  const list = join(folder, "sections.txt");
  await writeFile(list, concatList(paths));
  const scale = encoderArgs(look).at(-1) ?? "12288";
  await ffmpeg(
    [
      "-f", "concat", "-safe", "0", "-i", list, "-i", sound, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy",
      "-video_track_timescale", scale, "-map_metadata", "-1", "-movflags", "+faststart", target,
    ],
    { signal },
  );
}

let version: Promise<string> | undefined;
/** The first line of what FFmpeg says about itself. A part made by another version isn't used again. */
function ffmpegVersion(): Promise<string> {
  version ??= run(tool("ffmpeg"), ["-version"]).then((said) => said.toString("utf8").split("\n")[0] ?? "");
  return version;
}

async function eachAtOnce<T>(items: readonly T[], most: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  const queue = items.entries();
  const lane = async (): Promise<void> => {
    for (const [index, item] of queue) await work(item, index);
  };
  await Promise.all(Array.from({ length: Math.min(most, items.length) }, lane));
}
