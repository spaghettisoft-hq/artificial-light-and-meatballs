import { luminance, readHex } from "../brands/ink";
import { contrast } from "../player/cards/tones";
import { BLACK, NIGHT, PAPER, PLAIN, WHITE } from "../theme/paints";

/** What a design is painted with. Ink always reads on the ground, and so does a headline in the accent. */
export type Colors = { ground: string; ink: string; accent: string };

export const SMALL_TEXT = 4.5;
export const LARGE_TEXT = 3;

export function loudness(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [value >> 16, (value >> 8) & 255, value & 255];
  return (Math.max(...channels) - Math.min(...channels)) / 255;
}

const best = (from: readonly string[], score: (hex: string) => number): string | undefined => from.toSorted((a, b) => score(b) - score(a))[0];

/** Every distinct color, in the order given. */
export const cleaned = (hexes: readonly string[]): string[] => [...new Set(hexes.flatMap((hex) => readHex(hex)?.toLowerCase() ?? []))];

/**
 * Up to four ways to use a few colors: on the dark one, on the light one, on the loudest and on the next
 * loudest. Near black and near white help out where a palette has no color that reads.
 */
export function schemesFrom(hexes: readonly string[]): Colors[] {
  const pool = cleaned(hexes);
  const darkest = best(pool, (hex) => -luminance(hex));
  const lightest = best(pool, luminance);
  const dark = darkest && luminance(darkest) < 0.09 ? darkest : NIGHT;
  const light = lightest && luminance(lightest) > 0.62 ? lightest : PAPER;
  const loud = pool.filter((hex) => hex !== dark && hex !== light && loudness(hex) > 0.25).sort((a, b) => loudness(b) - loudness(a));
  const inkOn = (ground: string): string => {
    const ink = best([light, dark], (hex) => contrast(hex, ground)) ?? light;
    return contrast(ink, ground) >= SMALL_TEXT ? ink : (best([WHITE, BLACK], (hex) => contrast(hex, ground)) ?? ink);
  };
  const paint = (ground: string): Colors => {
    const ink = inkOn(ground);
    // On the dark one, the lightest loud color shines most. Elsewhere it is the loudest that reads.
    const accents = [...(ground === dark ? loud.toSorted((a, b) => luminance(b) - luminance(a)) : loud), dark, light];
    return { ground, ink, accent: accents.find((hex) => hex !== ground && contrast(hex, ground) >= LARGE_TEXT) ?? ink };
  };
  // A loud color leads when the palette has an ink for it. Otherwise it would need black or white from outside.
  const own = (ground: string): boolean => Math.max(contrast(dark, ground), contrast(light, ground)) >= SMALL_TEXT;
  const grounds = [...loud.filter(own), ...loud.filter((hex) => !own(hex))].slice(0, 2);
  return cleaned([dark, light, ...grounds]).map(paint);
}

/** The colors that can be read on this one. Small letters need more. */
export const readableOn = (ground: string, hexes: readonly string[], least: number): string[] =>
  cleaned(hexes).filter((hex) => contrast(hex, ground) >= least);

const hexFrom = (channels: readonly number[]): string => `#${channels.map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, "0")).join("")}`;

/** Moves a color toward black or white until it is as dark or as light as asked. */
function toward(hex: string, target: 0 | 255, isThere: (light: number) => boolean): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [value >> 16, (value >> 8) & 255, value & 255];
  for (let part = 0; part < 1; part += 0.05) {
    const mixed = hexFrom(channels.map((channel) => channel + (target - channel) * part));
    if (isThere(luminance(mixed))) return mixed;
  }
  return target === 0 ? NIGHT : PAPER;
}

type Bucket = { red: number; green: number; blue: number; count: number };

/** A dark, a light and up to two loud colors that are already in a picture. `pixels` is RGBA. */
export function paletteOf(pixels: ArrayLike<number>): string[] {
  const buckets = new Map<number, Bucket>();
  let total = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    const [red = 0, green = 0, blue = 0, alpha = 0] = [pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3]];
    if (alpha < 128) continue;
    total += 1;
    const key = ((red >> 5) << 6) | ((green >> 5) << 3) | (blue >> 5);
    const bucket = buckets.get(key) ?? { red: 0, green: 0, blue: 0, count: 0 };
    bucket.red += red;
    bucket.green += green;
    bucket.blue += blue;
    bucket.count += 1;
    buckets.set(key, bucket);
  }
  const found = [...buckets.values()].filter(({ count }) => count > total * 0.006).map(({ red, green, blue, count }) => ({ hex: hexFrom([red / count, green / count, blue / count]), share: count / total }));
  if (found.length === 0) return [...PLAIN];
  const darkest = best(found.map(({ hex }) => hex), (hex) => -luminance(hex)) ?? NIGHT;
  const lightest = best(found.map(({ hex }) => hex), luminance) ?? PAPER;
  // A little of a loud color counts for more than a lot of a dull one.
  const loud = found.filter(({ hex }) => loudness(hex) > 0.28).sort((a, b) => loudness(b.hex) * b.share ** 0.3 - loudness(a.hex) * a.share ** 0.3);
  const [first] = loud;
  const second = first && loud.find(({ hex }) => turn(hex, first.hex) > 45);
  const rest = [first?.hex, second?.hex].flatMap((hex) => hex ?? []);
  return cleaned([toward(darkest, 0, (light) => light < 0.025), toward(lightest, 255, (light) => light > 0.8), ...(rest.length > 0 ? rest : PLAIN.slice(2))]);
}

/** How far apart two colors are around the wheel, in degrees. */
function turn(one: string, other: string): number {
  const apart = Math.abs(hue(one) - hue(other));
  return Math.min(apart, 360 - apart);
}

function hue(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const [red, green, blue] = [value >> 16, (value >> 8) & 255, value & 255];
  return (Math.atan2(Math.sqrt(3) * (green - blue), 2 * red - green - blue) * 180) / Math.PI + 180;
}
