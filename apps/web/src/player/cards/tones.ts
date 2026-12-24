import { luminance } from "../../brands/ink";

/*
 * How light a picture is, square by square. It is measured once, when the picture is chosen, and kept with
 * the words. So the page and the renderer always agree on how to make words read over it.
 */

/** Squares along each side. */
export const GRID = 16;

/** The dark and the light parts of one square, as the eye sees them, from 0 to 1. Far apart in a busy one. */
export type Tone = { low: number; high: number };
/** Width over height, then the squares, row by row. */
export type Tones = { ratio: number; cells: readonly Tone[] };
export type Rect = { x: number; y: number; w: number; h: number };
/** What stays in view, in hundredths, and how far in. */
export type Crop = { x: number; y: number; zoom: number };

export const WHOLE: Crop = { x: 50, y: 50, zoom: 1 };
export const NEAREST = 6;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export function writeTones({ ratio, cells }: Tones): string {
  const digit = (value: number): string => Math.round(clamp(value, 0, 1) * 15).toString(16);
  return `${ratio.toFixed(4)}:${cells.map(({ low, high }) => digit(low) + digit(high)).join("")}`;
}

export function readTones(text: string | undefined): Tones | undefined {
  const [, ratio = "", cells = ""] = /^([\d.]+):([0-9a-f]+)$/.exec(text ?? "") ?? [];
  if (!(Number(ratio) > 0) || cells.length !== 2 * GRID * GRID) return undefined;
  const digit = (at: number): number => Number.parseInt(cells.charAt(at), 16) / 15;
  return { ratio: Number(ratio), cells: Array.from({ length: GRID * GRID }, (_, cell) => ({ low: digit(cell * 2), high: digit(cell * 2 + 1) })) };
}

export const writeCrop = ({ x, y, zoom }: Crop): string => [x, y, zoom].map((value) => Number(value.toFixed(2))).join(" ");

export function readCrop(text: string | undefined): Crop {
  const [x = Number.NaN, y = Number.NaN, zoom = 1] = (text ?? "").split(" ").map(Number);
  if (![x, y, zoom].every(Number.isFinite)) return WHOLE;
  return { x: clamp(x, 0, 100), y: clamp(y, 0, 100), zoom: clamp(zoom, 1, NEAREST) };
}

/** Size of a covering picture over the size of its frame, each way. */
export function spread(picture: number, frame: number, zoom: number): { x: number; y: number } {
  return picture > frame ? { x: (picture / frame) * zoom, y: zoom } : { x: zoom, y: (frame / picture) * zoom };
}

/** The part of a picture that lies under a part of its frame, both from 0 to 1. */
export function under(part: Rect, picture: number, frame: number, crop: Crop): Rect {
  const size = spread(picture, frame, crop.zoom);
  const left = ((size.x - 1) * crop.x) / 100;
  const top = ((size.y - 1) * crop.y) / 100;
  return { x: (left + part.x) / size.x, y: (top + part.y) / size.y, w: part.w / size.x, h: part.h / size.y };
}

/** How dark and how light it gets in a part of the picture, without the odd square out. */
export function rangeIn({ cells }: Tones, { x, y, w, h }: Rect): Tone {
  const span = (from: number, size: number): [number, number] => {
    const first = clamp(Math.floor(from * GRID), 0, GRID - 1);
    return [first, clamp(Math.ceil((from + size) * GRID) - 1, first, GRID - 1)];
  };
  const [left, right] = span(x, w);
  const [top, bottom] = span(y, h);
  const found: Tone[] = [];
  for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++) found.push(cells[row * GRID + column] ?? { low: 0, high: 1 });
  const odd = Math.floor(found.length * 0.05);
  const lows = found.map(({ low }) => low).sort((a, b) => a - b);
  const highs = found.map(({ high }) => high).sort((a, b) => b - a);
  return { low: lows[odd] ?? 0, high: highs[odd] ?? 1 };
}

const toLight = (seen: number): number => (seen <= 0.04045 ? seen / 12.92 : ((seen + 0.055) / 1.055) ** 2.4);
const toSeen = (light: number): number => (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055);

/** Contrast between two amounts of light, from 1 to 21. */
const between = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
export const contrast = (one: string, other: string): number => between(luminance(one), luminance(other));

/** How a square of a picture looks once a color lies over it. */
const veiled = (tone: number, veil: string, alpha: number): number => toLight(tone * (1 - alpha) + toSeen(luminance(veil)) * alpha);

const STEP = 0.04;

/** Not even a solid layer is enough, because the ink doesn't read on that color. */
export const NEVER = 2;

/** The least of a color that has to lie over part of a picture before ink reads on all of it, from 0 to 1. */
export function veilNeeded(ink: string, veil: string, range: Tone, least: number): number {
  const light = luminance(ink);
  for (let alpha = 0; alpha <= 1; alpha += STEP) {
    if (between(light, veiled(range.low, veil, alpha)) >= least && between(light, veiled(range.high, veil, alpha)) >= least) return alpha;
  }
  return NEVER;
}
