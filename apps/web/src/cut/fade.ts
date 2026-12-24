import { mediaUrl, stripTiles } from "../media";
import type { DataOf } from "../protocol";

/** As dark as the poster's own rule for black, out of 255. */
const BLACK = 24;
/** A fade is over once the picture is nearly as bright as it gets. */
const LIT = 0.8;
/** No film fades in for longer than this. */
const LONGEST_SECONDS = 8;
const COLUMNS = 10;

/** How bright each picture of a video's filmstrip is, from 0 to 255. They are evenly spaced, and the first is its first frame. */
export async function levelsOf({ derived, frames, fps }: DataOf<"asset">): Promise<number[]> {
  if (!derived.strip || !frames || !fps) return [];
  const strip = new Image();
  strip.src = mediaUrl(derived.strip);
  await strip.decode();
  const tiles = stripTiles(frames, fps);
  const [columns, rows] = [Math.min(COLUMNS, tiles), Math.ceil(tiles / COLUMNS)];
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [strip.naturalWidth, strip.naturalHeight];
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen) return [];
  pen.drawImage(strip, 0, 0);
  const [width, height] = [Math.floor(canvas.width / columns), Math.floor(canvas.height / rows)];
  return Array.from({ length: tiles }, (_, tile) => {
    const { data } = pen.getImageData((tile % COLUMNS) * width, Math.floor(tile / COLUMNS) * height, width, height);
    let sum = 0;
    for (let at = 0; at < data.length; at += 4) sum += 0.2126 * (data[at] ?? 0) + 0.7152 * (data[at + 1] ?? 0) + 0.0722 * (data[at + 2] ?? 0);
    return sum / (width * height);
  });
}

/** The first frame after a fade in from black, or 0 when a film doesn't open on black or never gets light. */
export function litFrame(levels: readonly number[], { frames, fps }: { frames: number; fps: number }): number {
  const opening = levels.slice(0, Math.ceil((LONGEST_SECONDS * fps * levels.length) / frames));
  const [first = BLACK] = opening;
  const most = Math.max(...opening);
  if (first >= BLACK || most < BLACK) return 0;
  return Math.floor((opening.findIndex((level) => level >= Math.max(BLACK, most * LIT)) * frames) / levels.length);
}
