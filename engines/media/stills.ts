import { stat } from "node:fs/promises";
import { rmWithRetry } from "../process.ts";
import { ffmpeg, type RunOptions, ToolError } from "../tool.ts";
import { fitInside, TO_JPEG, toStandardRange } from "./filters.ts";
import type { PictureFacts } from "./probe.ts";

/** Darker than this on average (of 255) is a black frame. */
const BLACK = 24;
const POSTER_SIZE = 960;
const WEB_SIZE = 1920;

/** A frame of a clip. Without one, it is the first, or the first you can see when the clip opens on black. */
export async function makePoster(video: string, target: string, { size = POSTER_SIZE, frame, ...options }: RunOptions & { size?: number; frame?: number | undefined } = {}): Promise<void> {
  const scale = `scale='min(${size},iw)':-2:${TO_JPEG}`;
  const take = async (input: string[], filters: string): Promise<void> => {
    // One from an earlier try would look like this one's.
    await rmWithRetry(target);
    await ffmpeg([...input, "-i", video, "-map", "0:v:0", "-vf", filters, "-frames:v", "1", "-q:v", "3", target], options);
    // Until version 7, FFmpeg was content when no frame got through, and wrote nothing.
    const made = await stat(target).catch(() => undefined);
    if (!made?.size) throw new ToolError("No frame of that video got through.");
  };
  if (frame !== undefined) {
    await take([], `select='gte(n,${frame})',${scale}`);
    return;
  }
  const visible = `signalstats,metadata=select:key=lavfi.signalstats.YAVG:value=${BLACK}:function=greater`;
  try {
    await take(["-t", "10"], `${visible},${scale}`);
  } catch (error) {
    // No frame got through, so all of it is black.
    if (!(error instanceof ToolError)) throw error;
    await take([], scale);
  }
}

export const STRIP_COLUMNS = 10;
const STRIP_MOST = 100;
const TILE_HEIGHT = 120;

/** How many pictures a filmstrip holds: two for each second, up to a hundred. */
export function stripTiles(frames: number, fps: number): number {
  return Math.min(STRIP_MOST, Math.max(1, Math.ceil((frames * 2) / fps - 1e-6)), Math.max(1, frames));
}

/** One picture of evenly spaced frames, ten to a row. Tile i shows frame floor(i * frames / tiles). */
export async function makeStrip(
  video: string,
  target: string,
  clip: { frames: number; fps: number; width: number; height: number },
  options?: RunOptions,
): Promise<{ tiles: number }> {
  const tiles = stripTiles(clip.frames, clip.fps);
  const rows = Math.ceil(tiles / STRIP_COLUMNS);
  const columns = Math.min(tiles, STRIP_COLUMNS);
  const width = Math.max(2, Math.round((TILE_HEIGHT * clip.width) / clip.height / 2) * 2);
  // A frame is kept when it is the first at or past the next tile's place.
  const pick = `select='gte(n,floor(selected_n*${clip.frames}/${tiles}))'`;
  const filters = `${pick},scale=${width}:${TILE_HEIGHT}:flags=area:${TO_JPEG},tile=${columns}x${rows}`;
  await ffmpeg(["-i", video, "-map", "0:v:0", "-vf", filters, "-frames:v", "1", "-fps_mode", "passthrough", "-q:v", "4", target], options);
  return { tiles };
}

/** A web-sized picture and a small one. WebP keeps see-through parts. */
export async function makeWebImage(
  source: string,
  targets: { web: string; poster: string },
  facts: PictureFacts,
  options?: RunOptions,
): Promise<void> {
  const sized = (most: number): string => {
    const { width, height } = fitInside(facts.width, facts.height, most);
    return [...toStandardRange(facts), `scale=${width}:${height}:flags=lanczos`].join(",");
  };
  const encode = ["-frames:v", "1", "-c:v", "libwebp", "-quality", "86", "-map_metadata", "-1"];
  await ffmpeg(["-i", source, "-vf", sized(WEB_SIZE), ...encode, targets.web, "-vf", sized(480), ...encode, targets.poster], options);
}
