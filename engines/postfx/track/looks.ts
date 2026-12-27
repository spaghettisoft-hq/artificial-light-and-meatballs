// What a followed thing looks like in each frame, against the frame that the director showed: how bright it is there, what
// is in front of it, how blurred it is, and what it would look like without anything written on it.
import { GRID, MATTE } from "./artifacts.ts";
import { type Homography, moved, type Point } from "./homography.ts";
import type { Frames } from "./image.ts";
import type { Spot } from "./flow.ts";

const places = (side: number): Point[] => Array.from({ length: side * side }, (_, index) => [((index % side) + 0.5) / side, (Math.floor(index / side) + 0.5) / side]);
const FINE = places(MATTE);
/** The first and the last of a row lie right on the edges. */
const COARSE: Point[] = Array.from({ length: GRID * GRID }, (_, index) => [(index % GRID) / (GRID - 1), Math.floor(index / GRID) / (GRID - 1)]);

const ramp = (value: number, from: number, to: number): number => Math.min(1, Math.max(0, (value - from) / (to - from)));
const luma = (rgb: Float32Array, at: number): number => 0.2126 * (rgb[at] ?? 0) + 0.7152 * (rgb[at + 1] ?? 0) + 0.0722 * (rgb[at + 2] ?? 0);
const median = (all: number[]): number => all.sort((a, b) => a - b)[all.length >> 1] ?? 0;

/** The thing as if somebody looked straight at it, `MATTE` pixels on each side. */
export function straightened(frames: Frames, index: number, homography: Homography): Float32Array {
  const out = new Float32Array(FINE.length * 3);
  for (const [at, uv] of FINE.entries()) {
    const [x, y] = moved(homography, uv);
    frames.color(index, x, y, out, at * 3);
  }
  return out;
}

export type Reference = { patch: Float32Array; plate: Float32Array; /** How bright each place of the plate is, against the rest of it. */ shade: Float32Array };

/** A little on top, so that a dark place doesn't turn noise into light. */
const DARK = 10;

type Sight = { index: number; homography: Homography };
const MOST_SIGHTS = 15;

/** How many of the others have to look like the frame that the director showed, in one place, for that one to count there. */
const AGREE = 0.25;
const ALIKE = 26;

/**
 * What it looks like with nothing in front of it. That is how the director showed it, except in a place where hardly any other frame
 * looks like that. Then something was in front of it just there, and the middle one of all the others has it right.
 */
function clearPatch(frames: Frames, pin: Sight, sure: readonly Sight[]): Float32Array {
  const shown = straightened(frames, pin.index, pin.homography);
  const step = Math.max(1, sure.length / MOST_SIGHTS);
  const some = Array.from({ length: Math.min(MOST_SIGHTS, sure.length) }, (_, at) => sure[Math.floor(at * step)]).filter((one) => one !== undefined);
  if (some.length < 5) return shown;
  const patches = some.map(({ index, homography }) => {
    const patch = straightened(frames, index, homography);
    const bright = median(FINE.map((_, at) => (luma(patch, at * 3) + DARK) / (luma(shown, at * 3) + DARK)));
    return { patch, bright };
  });
  const clear = shown.slice();
  for (let at = 0; at < clear.length; at += 3) {
    const parts = [0, 1, 2].map((part) => patches.map(({ patch, bright }) => (patch[at + part] ?? 0) / bright));
    const agree = patches.filter((_, one) => parts.every((all, part) => Math.abs((all[one] ?? 0) - (shown[at + part] ?? 0)) < ALIKE)).length;
    if (agree < patches.length * AGREE) for (const [part, all] of parts.entries()) clear[at + part] = median(all);
  }
  return clear;
}

/** What is under the old words, from the narrow band just inside the edges, where there are none. `sure` are more frames that show it. */
export function referenceOf(frames: Frames, pin: Sight, sure: readonly Sight[]): Reference {
  const patch = clearPatch(frames, pin, sure);
  const rim: { at: Point; color: Float32Array }[] = [];
  for (const [index, place] of FINE.entries()) {
    const inset = Math.min(place[0], place[1], 1 - place[0], 1 - place[1]) * MATTE;
    if (inset > 1 && inset < 3) rim.push({ at: place, color: patch.slice(index * 3, index * 3 + 3) });
  }
  // A word that touches the edge, or somebody's thumb, isn't what the thing is made of.
  const middle = [0, 1, 2].map((part) => median(rim.map(({ color }) => color[part] ?? 0)));
  const off = ({ color }: { color: Float32Array }): number => Math.max(...middle.map((one, part) => Math.abs(one - (color[part] ?? 0))));
  const usual = median(rim.map(off));
  const clean = rim.filter((one) => off(one) <= Math.max(16, usual * 3));
  const plate = new Float32Array(COARSE.length * 3);
  for (const [at, [u, v]] of COARSE.entries()) {
    const [sum, total] = [new Float64Array(3), { weight: 0 }];
    for (const { at: [x, y], color } of clean) {
      const weight = 1 / ((x - u) ** 2 + (y - v) ** 2 + 0.01) ** 1.5;
      total.weight += weight;
      for (let part = 0; part < 3; part++) sum[part] = (sum[part] ?? 0) + weight * (color[part] ?? 0);
    }
    for (let part = 0; part < 3; part++) plate[at * 3 + part] = (sum[part] ?? 0) / total.weight / 255;
  }
  const bright = COARSE.map((_, at) => luma(plate, at * 3));
  const usualLight = bright.reduce((sum, one) => sum + one, 0) / bright.length;
  return { patch, plate, shade: Float32Array.from(bright, (one) => (usualLight > 0.02 ? one / usualLight : 1)) };
}

export type Look = { light: Float32Array; plate: Float32Array; matte: Uint8Array; blur: number; grain: number };

export function lookOf(frames: Frames, index: number, homography: Homography, reference: Reference): Look {
  const patch = straightened(frames, index, homography);
  const ratio = Float32Array.from(FINE, (_, at) => (luma(patch, at * 3) + DARK) / (luma(reference.patch, at * 3) + DARK));
  const usual = median([...ratio]);
  let light: Float32Array = new Float32Array(COARSE.length).fill(usual);
  let isFree = freeOf(patch, reference.patch, light);
  // What is in front of it says nothing about its light, and the light says better what is in front of it.
  for (let round = 0; round < 2; round++) {
    light = lightOf(ratio, isFree, usual);
    isFree = freeOf(patch, reference.patch, light);
  }
  const plate = Float32Array.from(reference.plate, (one, at) => one * (light[Math.floor(at / 3)] ?? 1));
  return {
    light: Float32Array.from(light, (one, at) => one * (reference.shade[at] ?? 1)),
    plate,
    matte: matteOf(isFree),
    blur: blurOf(patch, reference.patch, light, isFree),
    grain: grainOf(patch),
  };
}

/** Between the places of a grid, where a pixel of the patch is. */
function onGrid(grid: Float32Array, at: number): number {
  const [u, v] = FINE[at] ?? [0, 0];
  const [x, y] = [u * (GRID - 1), v * (GRID - 1)];
  const [x0, y0] = [Math.min(GRID - 2, Math.floor(x)), Math.min(GRID - 2, Math.floor(y))];
  const cell = (dx: number, dy: number): number => grid[(y0 + dy) * GRID + x0 + dx] ?? 1;
  return (cell(0, 0) * (1 - x + x0) + cell(1, 0) * (x - x0)) * (1 - y + y0) + (cell(0, 1) * (1 - x + x0) + cell(1, 1) * (x - x0)) * (y - y0);
}

/** 1 where the thing is still to be seen. An edge that is one pixel off is still the same thing, so its neighbors count too. */
function freeOf(patch: Float32Array, reference: Float32Array, light: Float32Array): Float32Array {
  const free = new Float32Array(FINE.length);
  for (let at = 0; at < FINE.length; at++) {
    const bright = onGrid(light, at);
    const [x, y] = [at % MATTE, Math.floor(at / MATTE)];
    let least = Number.POSITIVE_INFINITY;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || y + dy < 0 || x + dx >= MATTE || y + dy >= MATTE) continue;
        const other = ((y + dy) * MATTE + x + dx) * 3;
        let most = 0;
        for (let part = 0; part < 3; part++) most = Math.max(most, Math.abs((patch[at * 3 + part] ?? 0) - Math.min(255, (reference[other + part] ?? 0) * bright)));
        least = Math.min(least, most);
      }
    }
    free[at] = 1 - ramp(least / 255, 0.09, 0.17);
  }
  return free;
}

/** The middle one of each place and its neighbors, so a speck is nobody's hand. Then a soft edge, close to what is in front, because the old words would show beside it. */
function matteOf(free: Float32Array): Uint8Array {
  const around = (from: Float32Array, pick: (all: number[]) => number): Float32Array =>
    Float32Array.from(from, (_, at) => {
      const [x, y] = [at % MATTE, Math.floor(at / MATTE)];
      const all: number[] = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && y + dy >= 0 && x + dx < MATTE && y + dy < MATTE) all.push(from[(y + dy) * MATTE + x + dx] ?? 1);
      return pick(all);
    });
  const calm = around(around(free, median), median);
  const smaller = around(calm, (all) => Math.min(...all));
  return Uint8Array.from(around(smaller, (all) => ramp(all.reduce((sum, one) => sum + one, 0) / all.length, 0.1, 0.6)), (one) => Math.round(one * 255));
}

function lightOf(ratio: Float32Array, isFree: Float32Array, usual: number): Float32Array {
  return Float32Array.from(COARSE, ([u, v]) => {
    // What is known of the whole thing holds where nothing is to be seen.
    let [sum, total] = [usual * 2, 2];
    for (const [at, [x, y]] of FINE.entries()) {
      const far = ((x - u) ** 2 + (y - v) ** 2) * 100;
      if (far > 8) continue;
      const weight = Math.exp(-far) * (isFree[at] ?? 0);
      sum += weight * (ratio[at] ?? 1);
      total += weight;
    }
    return Math.min(4, sum / total);
  });
}

const BLURS = [0.5, 0.8, 1.2, 1.8, 2.6, 3.6];

/** How much the frame that was shown has to be blurred until it looks like this one. */
function blurOf(patch: Float32Array, reference: Float32Array, light: Float32Array, isFree: Float32Array): number {
  const here = Float32Array.from(FINE, (_, at) => luma(patch, at * 3) / Math.max(0.05, onGrid(light, at)));
  const then = Float32Array.from(FINE, (_, at) => luma(reference, at * 3));
  const off = (one: Float32Array): number => {
    let sum = 0;
    for (let at = 0; at < here.length; at++) sum += (isFree[at] ?? 0) * ((here[at] ?? 0) - (one[at] ?? 0)) ** 2;
    return sum;
  };
  const sharp = off(then);
  const best = BLURS.map((sigma) => ({ sigma, off: off(blurred(then, sigma)) })).reduce((least, one) => (one.off < least.off ? one : least));
  // Two frames are never the same, so a little better is nothing.
  return best.off < sharp * 0.8 && sharp > FINE.length * 2 ? best.sigma / MATTE : 0;
}

function blurred(from: Float32Array, sigma: number): Float32Array {
  const reach = Math.ceil(sigma * 2.5);
  const weights = Array.from({ length: 2 * reach + 1 }, (_, at) => Math.exp(-((at - reach) ** 2) / (2 * sigma * sigma)));
  const total = weights.reduce((sum, one) => sum + one, 0);
  const along = (source: Float32Array, dx: number, dy: number): Float32Array =>
    Float32Array.from(source, (_, at) => {
      const [x, y] = [at % MATTE, Math.floor(at / MATTE)];
      let sum = 0;
      for (const [index, weight] of weights.entries()) {
        const nx = Math.min(MATTE - 1, Math.max(0, x + (index - reach) * dx));
        const ny = Math.min(MATTE - 1, Math.max(0, y + (index - reach) * dy));
        sum += weight * (source[ny * MATTE + nx] ?? 0);
      }
      return sum / total;
    });
  return along(along(from, 1, 0), 0, 1);
}

/** What is left of the calmest parts once their own shape is taken out. Those have no words on them. */
function grainOf(patch: Float32Array): number {
  const blocks: number[] = [];
  for (let y = 1; y + 6 < MATTE; y += 6) {
    for (let x = 1; x + 6 < MATTE; x += 6) {
      let sum = 0;
      for (let dy = 0; dy < 6; dy++) {
        for (let dx = 0; dx < 6; dx++) {
          const at = ((y + dy) * MATTE + x + dx) * 3;
          const near = (luma(patch, at - 3) + luma(patch, at + 3) + luma(patch, at - MATTE * 3) + luma(patch, at + MATTE * 3)) / 4;
          sum += (luma(patch, at) - near) ** 2;
        }
      }
      blocks.push(Math.sqrt(sum / 36 / 1.25));
    }
  }
  blocks.sort((a, b) => a - b);
  return Math.min(0.2, (blocks[Math.floor(blocks.length * 0.2)] ?? 0) / 255);
}

/** How far each place is from where a flat thing would have it, from the spots around it. Far from any of them, nobody knows, so it isn't. */
export function meshOf(spots: readonly Spot[]): [number, number][] {
  const near = spots.filter(({ isIn }) => isIn);
  return COARSE.map(([u, v]) => {
    let [x, y, total] = [0, 0, 1.5];
    for (const { at: [su, sv], off } of near) {
      const weight = Math.exp(-((su - u) ** 2 + (sv - v) ** 2) * 60);
      x += weight * off[0];
      y += weight * off[1];
      total += weight;
    }
    return [x / total, y / total];
  });
}
