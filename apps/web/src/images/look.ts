import { useEffect, useState } from "react";
import { GRID, type Tone, writeTones } from "../player/cards/tones";
import { paletteOf } from "./colors";

/** What a picture looks like, in numbers. Measured once for each address. */
export type PictureLook = { tones: string; colors: string[]; /** The color it mostly is. */ ink: string };

/** Enough to see a texture that would get in the way of letters. */
const SIDE = GRID * 12;
const SOLID = 230;
const known = new Map<string, PictureLook>();
const asked = new Map<string, Promise<PictureLook | null>>();

export function measure(url: string): Promise<PictureLook | null> {
  const before = asked.get(url);
  if (before) return before;
  const asking = look(url).then((found) => {
    if (found) known.set(url, found);
    else asked.delete(url);
    return found;
  });
  asked.set(url, asking);
  return asking;
}

async function look(url: string): Promise<PictureLook | null> {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = SIDE;
  canvas.height = SIDE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || !image.naturalHeight) return null;
  context.drawImage(image, 0, 0, SIDE, SIDE);
  const { data } = context.getImageData(0, 0, SIDE, SIDE);
  return { tones: writeTones({ ratio: image.naturalWidth / image.naturalHeight, cells: cellsOf(data) }), colors: paletteOf(data), ink: meanOf(data) };
}

/** The dark and the light parts of each square. A color not known yet shows through a cut-out, so there it counts as both. */
export function cellsOf(pixels: ArrayLike<number>): Tone[] {
  const side = Math.sqrt(pixels.length / 4);
  const step = side / GRID;
  return Array.from({ length: GRID * GRID }, (_, cell) => {
    const [left, top] = [(cell % GRID) * step, Math.floor(cell / GRID) * step];
    const seen: number[] = [];
    for (let y = top; y < top + step; y++) {
      for (let x = left; x < left + step; x++) {
        const at = (y * side + x) * 4;
        if ((pixels[at + 3] ?? 255) < SOLID) {
          seen.push(0, 1);
          continue;
        }
        const light = (0.2126 * (pixels[at] ?? 0) + 0.7152 * (pixels[at + 1] ?? 0) + 0.0722 * (pixels[at + 2] ?? 0)) / 255;
        seen.push(light);
      }
    }
    seen.sort((a, b) => a - b);
    const odd = Math.floor(seen.length * 0.035);
    return { low: seen[odd] ?? 1, high: seen.at(-1 - odd) ?? 1 };
  });
}

function meanOf(pixels: ArrayLike<number>): string {
  const sums = [0, 0, 0];
  let all = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3] ?? 0;
    for (let channel = 0; channel < 3; channel++) sums[channel] = (sums[channel] ?? 0) + (pixels[at + channel] ?? 0) * alpha;
    all += alpha;
  }
  return `#${sums.map((sum) => Math.round(all > 0 ? sum / all : 128).toString(16).padStart(2, "0")).join("")}`;
}

/** The looks of these pictures, as they become known. An address that stays keeps its answer. */
export function useLooks(urls: readonly string[]): (url: string | null | undefined) => PictureLook | undefined {
  const [, arrived] = useState(0);
  const wanted = urls.join("\n");
  useEffect(() => {
    let isHere = true;
    for (const url of wanted.split("\n")) {
      if (url && !known.has(url)) void measure(url).then(() => isHere && arrived((count) => count + 1));
    }
    return () => {
      isHere = false;
    };
  }, [wanted]);
  return (url) => (url ? known.get(url) : undefined);
}
