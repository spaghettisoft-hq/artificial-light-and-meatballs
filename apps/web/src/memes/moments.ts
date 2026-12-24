/** A part of a clip worth looking at, in frames of the cut, and what gave it away. */
export type Moment = { in: number; frames: number; peak: number; because: "sound" | "movement" };

type Clip = {
  /** The clip's length, counted in frames of the cut. */
  frames: number;
  fps: number;
  /** How loud it is, evenly spaced over the clip. Empty for a clip with no sound. */
  loud: readonly number[];
  /** How much the picture changes, evenly spaced over the clip. */
  moving: readonly number[];
};

/** Sound and picture are compared this often. */
const PER_SECOND = 4;
const MOST = 3;
/** Room to see it coming, and to see how everybody takes it. */
const BEFORE_SECONDS = 2;
const AFTER_SECONDS = 2.5;
const APART_SECONDS = 2.5;
/** Shorter than this and there is nothing to choose. */
const WHOLE_SECONDS = 5;

/**
 * The likeliest moments, best first. A bang or a jump after calm counts, and steady noise doesn't. The
 * writers look at these before anything else, and he can move along the clip to any other place.
 */
export function findMoments({ frames, fps, loud, moving }: Clip): Moment[] {
  const seconds = frames / fps;
  const slices = Math.max(1, Math.round(seconds * PER_SECOND));
  const sound = surprise(resample(loud, slices));
  const picture = surprise(resample(moving, slices));
  if (seconds <= WHOLE_SECONDS) return [{ in: 0, frames, peak: Math.floor((highest(sound, picture) / slices) * frames), because: "movement" }];

  const score = sound.map((value, index) => value + 0.8 * (picture[index] ?? 0));
  const found: Moment[] = [];
  const order = score.map((_, index) => index).sort((a, b) => (score[b] ?? 0) - (score[a] ?? 0) || a - b);
  for (const index of order) {
    const peak = Math.min(frames - 1, Math.round((index / PER_SECOND) * fps));
    if ((score[index] ?? 0) <= 0 || found.some((one) => Math.abs(one.peak - peak) < APART_SECONDS * fps)) continue;
    const length = Math.min(frames, Math.round((BEFORE_SECONDS + AFTER_SECONDS) * fps));
    const start = Math.max(0, Math.min(frames - length, peak - Math.round(BEFORE_SECONDS * fps)));
    found.push({ in: start, frames: length, peak, because: (sound[index] ?? 0) >= 0.8 * (picture[index] ?? 0) ? "sound" : "movement" });
    if (found.length === MOST) break;
  }
  return found.length > 0 ? found : [{ in: 0, frames: Math.min(frames, WHOLE_SECONDS * fps), peak: 0, because: "movement" }];
}

const highest = (sound: readonly number[], picture: readonly number[]): number => {
  const score = sound.map((value, index) => value + (picture[index] ?? 0));
  return score.indexOf(Math.max(...score));
};

/** The largest value in each of `count` equal parts. */
function resample(values: readonly number[], count: number): number[] {
  if (values.length === 0) return Array.from({ length: count }, () => 0);
  return Array.from({ length: count }, (_, index) => {
    const from = Math.floor((index * values.length) / count);
    const to = Math.max(from + 1, Math.floor(((index + 1) * values.length) / count));
    return Math.max(...values.slice(from, to));
  });
}

/** How far each value stands out over the second before it, from 0 to 1. */
function surprise(values: readonly number[]): number[] {
  const most = Math.max(...values, 0);
  if (most === 0) return values.map(() => 0);
  return values.map((value, index) => {
    const before = values.slice(Math.max(0, index - PER_SECOND), index);
    const calm = before.length > 0 ? before.reduce((sum, one) => sum + one, 0) / before.length : value;
    return Math.max(0, value - calm) / most;
  });
}

export const TILE = { width: 16, height: 9 } as const;

/**
 * How much each frame of a filmstrip differs from the one before. `gray` is the strip with every frame
 * shrunk to `TILE`, one byte a pixel.
 */
export function movementIn(gray: Uint8Array, tiles: number, columns: number): number[] {
  const across = columns * TILE.width;
  return Array.from({ length: tiles }, (_, tile) => {
    if (tile === 0) return 0;
    let sum = 0;
    for (let y = 0; y < TILE.height; y += 1) {
      for (let x = 0; x < TILE.width; x += 1) sum += Math.abs(at(tile, x, y) - at(tile - 1, x, y));
    }
    return sum / (TILE.width * TILE.height);
  });
  function at(tile: number, x: number, y: number): number {
    return gray[(Math.floor(tile / columns) * TILE.height + y) * across + (tile % columns) * TILE.width + x] ?? 0;
  }
}
