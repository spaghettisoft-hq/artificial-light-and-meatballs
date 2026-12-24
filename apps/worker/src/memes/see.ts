import { join } from "node:path";
import { bringLabelFont } from "../../../../engines/media/label.ts";
import { ffmpeg } from "../../../../engines/tool.ts";
import { clipFrames } from "../../../web/src/film/timing.ts";
import { stripTiles } from "../../../web/src/media/address.ts";
import { findMoments, type Moment, movementIn, TILE } from "../../../web/src/memes/moments.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import type { JobContext } from "../job.ts";
import { makeSheets } from "../panel/frames.ts";
import { readFile } from "node:fs/promises";

type Asset = EntityOf<"asset">;
type Tools = Pick<JobContext, "files" | "folder" | "signal">;

const SHEET_FRAMES = 12;
const COLUMNS = 10;

/** What a writer gets to look at, and where in a clip to look first. */
export type Seen = { images: string[]; moments: Moment[]; frames: number };

/** The picture itself, or a clip as twelve frames with their times. */
export async function lookAt(tools: Tools, asset: Asset, fps: number): Promise<Seen> {
  const { files, folder, signal } = tools;
  const { data } = asset;
  if (data.media === "image") {
    const source = await files.download(data.derived.proxy ?? data.sha256, data.derived.proxy ? "image/webp" : data.mime, signal);
    const picture = join(folder, "picture.jpg");
    await ffmpeg(["-i", source, "-vf", "scale='min(1280,iw)':-2", "-frames:v", "1", "-q:v", "3", picture], { signal });
    return { images: [picture], moments: [], frames: 0 };
  }
  const frames = clipFrames(data, fps) ?? 0;
  const video = await files.download(data.derived.proxy ?? data.sha256, "video/mp4", signal);
  const count = Math.min(SHEET_FRAMES, frames);
  // Half a step in, so the first and the last picture both say something.
  const shown = Array.from({ length: count }, (_, index) => Math.floor(((index + 0.5) * frames) / count));
  const [images, moments] = await Promise.all([makeSheets({ video, frames: shown, fps, folder, signal }), momentsIn(tools, data, fps)]);
  return { images, moments, frames };
}

/** The same moments the room marks on its filmstrip, from the same two small files. */
export async function momentsIn({ files, signal }: Pick<Tools, "files" | "signal">, data: DataOf<"asset">, fps: number): Promise<Moment[]> {
  const { peaks, strip } = data.derived;
  const [loud, moving] = await Promise.all([
    peaks ? files.download(peaks, "application/json", signal).then(async (path) => (JSON.parse(await readFile(path, "utf8")) as { values: number[] }).values) : [],
    strip && data.frames && data.fps ? files.download(strip, "image/jpeg", signal).then((path) => movement(path, stripTiles(data.frames ?? 1, data.fps ?? fps), signal)) : [],
  ]);
  return findMoments({ frames: clipFrames(data, fps) ?? 0, fps, loud, moving });
}

async function movement(strip: string, tiles: number, signal: AbortSignal): Promise<number[]> {
  const columns = Math.min(COLUMNS, tiles);
  const size = `${columns * TILE.width}:${Math.ceil(tiles / COLUMNS) * TILE.height}`;
  const gray = await ffmpeg(["-i", strip, "-vf", `scale=${size}:flags=area,format=gray`, "-f", "rawvideo", "pipe:1"], { signal });
  return movementIn(gray, tiles, columns);
}

const CELL = { width: 480, height: 300 } as const;
const PER_ROW = 4;

/** Small pictures from the library on one sheet, numbered from 1. */
export async function numberedSheet({ files, folder, signal }: Tools, posters: readonly string[]): Promise<string> {
  const font = await bringLabelFont(folder);
  await Promise.all(
    posters.map(async (sha256, index) => {
      const source = await files.download(sha256, "image/jpeg", signal);
      const { width, height } = CELL;
      const filters = `scale=${width}:${height - 30}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:0:black,drawtext=fontfile=${font}:text='${index + 1}':fontcolor=white:fontsize=24:x=(w-tw)/2:y=${height - 26}`;
      await ffmpeg(["-i", source, "-vf", filters, "-frames:v", "1", "-q:v", "4", join(folder, `choice-${String(index).padStart(2, "0")}.jpg`)], { signal, cwd: folder });
    }),
  );
  const sheet = join(folder, "library.jpg");
  const rows = Math.ceil(posters.length / PER_ROW);
  await ffmpeg(["-i", join(folder, "choice-%02d.jpg"), "-vf", `tile=${PER_ROW}x${rows}:nb_frames=${posters.length}:padding=6`, "-frames:v", "1", "-q:v", "4", sheet], { signal });
  return sheet;
}
