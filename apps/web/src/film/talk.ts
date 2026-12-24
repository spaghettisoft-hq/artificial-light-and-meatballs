import type { BeatSpan, Film, Span } from "./film";
import { lastStarting } from "./locate";
import { countWords, isOnScreen } from "./timing";

/** What happens between two clicks: the lines he says, over the pictures behind them. */
export type Click = Span & {
  /** Its last line, or its scene when nobody speaks. An edit anywhere else leaves it alone. */
  id: string;
  sceneId: string;
  beats: BeatSpan[];
};

/** Cuts a talk at its clicks. Every line is in exactly one of them, in script order. */
export function clicksOf(film: Film): Click[] {
  const ends = film.cues.map(({ at }) => at + 1);
  if ((ends.at(-1) ?? 0) < film.frames) ends.push(film.frames);
  let from = 0;
  return ends.flatMap((end) => {
    const beats = film.beats.filter(({ at }) => at >= from && at < end);
    const scene = lastStarting(film.scenes, beats[0]?.at ?? from);
    // The pause before a line keeps the old picture up, and a click has to be seen at once.
    const at = beats[0]?.at ?? from;
    from = end;
    return scene && end > at ? [{ id: beats.at(-1)?.id ?? scene.id, sceneId: scene.id, at, frames: end - at, beats }] : [];
  });
}

/** Which click a frame belongs to. */
export function clickAt(clicks: readonly Click[], frame: number): number {
  return Math.max(0, clicks.findLastIndex(({ at }) => at <= frame));
}

export type Pace = {
  /** When each click should come up, in seconds from the start. */
  starts: number[];
  seconds: number;
};

/** A slide with nothing to say or watch is on screen about this long. */
const GLANCE_SECONDS = 3;

/** How a talk should run at his speed. With a length to aim for, it is stretched to fit. */
export function paceOf(film: Film, clicks: readonly Click[], wordsPerMinute: number, targetFrames?: number): Pace {
  const lengths = clicks.map((click) => {
    const words = click.beats.reduce((sum, beat) => sum + (isOnScreen(beat) ? 0 : countWords(beat.line)), 0);
    const spoken = (words * 60) / wordsPerMinute;
    return Math.max(spoken, clipSeconds(film, click)) || GLANCE_SECONDS;
  });
  const natural = lengths.reduce((sum, length) => sum + length, 0);
  const stretch = targetFrames && natural > 0 ? targetFrames / film.fps / natural : 1;
  let at = 0;
  const starts = lengths.map((length) => {
    const start = at;
    at += length * stretch;
    return start;
  });
  return { starts, seconds: at };
}

function clipSeconds(film: Film, { at, frames }: Click): number {
  return film.segments.reduce((sum, { picture, ...segment }) => {
    if (picture.type !== "video" || picture.hold) return sum;
    const shown = Math.min(segment.at + segment.frames, at + frames) - Math.max(segment.at, at);
    return sum + Math.max(0, shown) / film.fps;
  }, 0);
}

/**
 * How far ahead he is, in seconds, or behind when it is negative. It is zero for as long as the slide
 * that is up is the one that should be, so the number never moves while he keeps to the plan.
 */
export function leadAt({ starts, seconds }: Pace, index: number, elapsed: number): number {
  const start = starts[index] ?? 0;
  const end = starts[index + 1] ?? seconds;
  return elapsed < start ? start - elapsed : elapsed > end ? end - elapsed : 0;
}
