import type { BeatSpan, Film, SceneSpan } from "../../film";

/** Pixels within which a boundary pulls, and the extra it takes to break away. */
export const SNAP_PIXELS = 7;
const RELEASE_PIXELS = 5;

/**
 * Sticks to the nearest mark. It takes a little more travel to leave a mark than to
 * find one, which is what makes it feel like a notch.
 */
export class Snapper {
  /** The mark it is holding now. */
  held: number | undefined;

  snap(value: number, marks: readonly number[], pixelsPerUnit: number): number {
    const reach = (held: boolean): number =>
      (SNAP_PIXELS + (held ? RELEASE_PIXELS : 0)) / pixelsPerUnit;
    if (this.held !== undefined && Math.abs(value - this.held) <= reach(true)) return this.held;
    this.held = this.nearest(value, marks, reach(false));
    return this.held ?? value;
  }

  /** The closest mark within reach. */
  nearest(value: number, marks: readonly number[], reach: number): number | undefined {
    let best: number | undefined;
    for (const mark of marks) {
      const near = Math.abs(mark - value);
      if (near <= reach && (best === undefined || near < Math.abs(best - value))) best = mark;
    }
    return best;
  }

  release(): void {
    this.held = undefined;
  }
}

/** Pauses a person can feel: none, then quarters of a second, then whole seconds. */
export function gapMarks(fps: number): number[] {
  const quarter = fps / 4;
  return [0, 1, 2, 3, 4, 6, 8, 12, 16, 20].map((steps) => Math.round(steps * quarter));
}

/** The pause under a point: the gap itself, or the seam where one could be added. */
export function gapNear(
  film: Film,
  x: number,
  toX: (frame: number) => number,
  reach: number,
): BeatSpan | undefined {
  let best: BeatSpan | undefined;
  let nearest = reach;
  for (const beat of film.beats) {
    const right = toX(beat.at);
    const left = toX(beat.at - beat.gap);
    if (left - reach > x) break;
    const away = x < left ? left - x : x > right ? x - right : 0;
    // Inside two overlapping reaches, prefer the seam itself.
    if (away < nearest || (away === 0 && nearest > 0)) {
      nearest = away;
      best = beat;
    }
  }
  return best;
}

/** A voice that runs past its line, under a point. */
export function overrunNear(
  film: Film,
  x: number,
  toX: (frame: number) => number,
  reach: number,
): BeatSpan | undefined {
  return film.beats.find(({ at, frames, overrun = 0 }) => {
    if (overrun <= 0) return false;
    return x >= toX(at + frames) - reach / 2 && x <= toX(at + frames + overrun) + reach / 2;
  });
}

export function sceneUnder(scenes: readonly SceneSpan[], frame: number): SceneSpan | undefined {
  return scenes.find(({ at, frames }) => frame >= at && frame < at + frames);
}
