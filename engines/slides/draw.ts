import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Film, VideoPicture } from "../../apps/web/src/film/index.ts";
import type { Drawing, Words } from "../cut/page/api.ts";
import { cardLookOf } from "../../apps/web/src/player/cards/look.ts";
import type { Easel, FaceFile, Size, Stage } from "../cut/stage.ts";
import { EXACT, fitInside, TAG_BT709, TO_JPEG, toBt709, toStandardRange } from "../media/filters.ts";
import { type PictureFacts, probe } from "../media/probe.ts";
import { ffmpeg, ffprobe } from "../tool.ts";
import type { Slide } from "./plan.ts";

type File = { path: string; mime: string };

export type DeckTools = {
  stage: Stage;
  /** The brand's own typefaces. */
  faces?: readonly FaceFile[];
  /** Brings an asset's file here and says what it is. */
  fetch: (assetId: string) => Promise<File>;
  /** For files that go away afterwards. */
  workFolder: string;
  signal?: AbortSignal | undefined;
  progress?: ((fraction: number, message: string) => void) | undefined;
};

/** A slide with everything a file needs to hold it. */
export type DrawnSlide = Slide & {
  /** The slide with its words left out. */
  picture: File;
  /** Its words, in the pixels of `size`. */
  words: Words[];
  /** What to put up to print it. */
  drawing: Drawing;
  /** The file behind `drawing`. */
  image?: File;
  /** The mark on a card. */
  logo?: File;
  /** Missing when all there is of the clip is one frozen frame. */
  movie?: Movie;
};

export type Movie = File & PictureFacts & {
  /** Where it starts and stops, in milliseconds. */
  from: number;
  to: number;
  /** All of it, in milliseconds. */
  length: number;
};

/** Long side of the pictures. Sharp on a 4K wall from where people sit, and still small enough to send. */
const LONG_SIDE = 2560;
/** Long side of a clip that has to be made again. */
const CLIP_SIDE = 1920;

export function deckSize({ width, height }: Size): Size {
  const scale = LONG_SIDE / Math.max(width, height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** Draws every slide with the player's own layers, so a slide looks like its frame. */
export async function drawSlides(film: Film, slides: readonly Slide[], size: Size, tools: DeckTools): Promise<DrawnSlide[]> {
  const movies = new Map<string, Promise<{ file: File; facts: PictureFacts; length: number }>>();
  const drawn: DrawnSlide[] = [];
  await tools.stage.use(size, async (easel) => {
    for (const [index, slide] of slides.entries()) {
      tools.signal?.throwIfAborted();
      tools.progress?.(index / slides.length, `Slide ${index + 1} of ${slides.length}`);
      drawn.push(await drawSlide(easel, film, slide, index, tools, movies));
    }
  });
  return drawn;
}

async function drawSlide(
  easel: Easel,
  film: Film,
  slide: Slide,
  index: number,
  tools: DeckTools,
  movies: Map<string, Promise<{ file: File; facts: PictureFacts; length: number }>>,
): Promise<DrawnSlide> {
  const { segment, clip, signs } = slide;
  const { fps } = film;
  const look = cardLookOf(film);
  const worn = look ? { look } : {};
  const at = slide.frame - segment.at;
  const overlays = signs.map(({ template, text, ...sign }) => ({
    type: "sign" as const, template, text, from: sign.at - segment.at, to: sign.at + sign.frames - segment.at,
  }));
  const path = join(tools.workFolder, `slide-${index + 1}`);

  if (clip) {
    const { assetId } = clip.picture;
    const key = `${assetId}/${clip.isHeard}`;
    let known = movies.get(key);
    if (!known) {
      known = prepareMovie(await tools.fetch(assetId), join(tools.workFolder, `clip-${movies.size + 1}.mp4`), clip.isHeard, tools);
      movies.set(key, known);
    }
    const { file, facts, length } = await known;
    const from = Math.min(length - 1, Math.round((clip.picture.in * 1000) / fps));
    const still = `${path}.jpg`;
    // Half a frame early, because asking for the very moment of a frame may give the one after it.
    await grab(file.path, facts, Math.max(0, from - 500 / fps), still, tools);
    await easel.show({ overlays, fps, ...worn }, undefined, undefined, undefined, tools.faces);
    const picture = { path: still, mime: "image/jpeg" };
    const framed = `${path}-framed.jpg`;
    // The print has the shape of the slide, so it is cropped here and not by the page.
    await frameOf(still, framed, easel.size, clip.picture, tools);
    const image = { path: framed, mime: "image/jpeg" };
    const drawnClip = { ...slide, words: await easel.words(at), drawing: { picture: { type: "still" as const, assetId }, overlays, fps, ...worn }, image };
    if (clip.frames === 0) return { ...drawnClip, picture: image };
    return {
      ...drawnClip,
      picture,
      movie: { ...file, ...facts, length, from, to: Math.min(length, from + Math.round((clip.frames * 1000) / fps)) },
    };
  }

  const { picture } = segment;
  if (picture.type === "video") throw new Error("A clip got this far without being one.");
  const assetId = picture.type === "card" ? picture.background : picture.assetId;
  const image = assetId && film.media[assetId] ? await tools.fetch(assetId) : undefined;
  const logo = picture.type === "card" && picture.logo && film.media[picture.logo] ? await tools.fetch(picture.logo) : undefined;
  await easel.show({ picture, overlays, fps, ...worn }, image, logo, undefined, tools.faces);
  const words = await easel.words(at);
  // Cards are flat and photographs are not.
  const type = picture.type === "card" && !image ? "png" : "jpeg";
  const file = { path: `${path}.${type === "png" ? "png" : "jpg"}`, mime: `image/${type}` };
  await writeFile(file.path, await easel.snap(at, type, true));
  return {
    ...slide,
    picture: file,
    words,
    ...(logo && { logo }),
    // A still has made its move, so what goes up is the picture of it.
    drawing: picture.type === "card" ? { picture, overlays, fps, ...worn } : { picture: { type: "still", assetId: picture.assetId }, overlays, fps, ...worn },
    ...(picture.type === "card" ? image && { image } : { image: file }),
  };
}

/** PowerPoint plays H.264 in an MP4 everywhere. Anything else is made into that. */
async function prepareMovie(source: File, target: string, isHeard: boolean, { signal }: DeckTools): Promise<{ file: File; facts: PictureFacts; length: number }> {
  const found = (await ffprobe(["-show_entries", "stream=codec_type,codec_name,pix_fmt:format=format_name", source.path], { signal })) as {
    streams?: { codec_type?: string; codec_name?: string; pix_fmt?: string }[];
    format?: { format_name?: string };
  };
  const picture = found.streams?.find((one) => one.codec_type === "video");
  const sound = found.streams?.find((one) => one.codec_type === "audio");
  const facts = (await probe(source.path, { signal })).picture;
  if (!facts) throw new Error("A clip in this talk has no picture to show.");
  const isPlain = picture?.codec_name === "h264" && picture.pix_fmt === "yuv420p" && !facts.highDynamicRange;
  const fits = Math.max(facts.width, facts.height) <= CLIP_SIDE;
  const { width, height } = fitInside(facts.width, facts.height, CLIP_SIDE);
  const filters = [...toStandardRange(facts), `scale=${width}:${height}:flags=${EXACT}:${toBt709(facts)}`, "setsar=1", "format=yuv420p"].join(",");
  await ffmpeg(
    [
      "-i", source.path, "-map", "0:v:0", ...(isHeard ? ["-map", "0:a:0?"] : []), "-sn", "-dn", "-map_metadata", "-1",
      ...(isPlain && fits ? ["-c:v", "copy"] : ["-vf", filters, "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-profile:v", "high", ...TAG_BT709]),
      ...(sound?.codec_name === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"]),
      "-movflags", "+faststart", target,
    ],
    { signal },
  );
  const made = await probe(target, { signal });
  if (!made.picture) throw new Error("A clip came out without a picture.");
  return { file: { path: target, mime: "video/mp4" }, facts: made.picture, length: made.durationMs ?? 1 };
}

/** One whole frame of a clip. */
async function grab(video: string, { matrix }: PictureFacts, ms: number, target: string, { signal }: DeckTools): Promise<void> {
  await ffmpeg(["-ss", (ms / 1000).toFixed(3), "-i", video, "-map", "0:v:0", "-vf", `scale=in_color_matrix=${matrix}:${TO_JPEG}:flags=${EXACT}`, "-frames:v", "1", "-q:v", "2", target], { signal });
}

async function frameOf(
  still: string,
  target: string,
  { width, height }: Size,
  { fit, focus = { x: 0.5, y: 0.5 } }: VideoPicture,
  { signal }: DeckTools,
): Promise<void> {
  const shape = fit === "cover"
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${width}:${height}:(iw-ow)*${focus.x}:(ih-oh)*${focus.y}`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`;
  await ffmpeg(["-i", still, "-vf", shape, "-q:v", "2", target], { signal });
}
