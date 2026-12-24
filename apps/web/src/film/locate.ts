import type { BeatSpan, Film, SceneSpan, Segment, ShotSpan, Span } from "./film";

/** The last span that starts at or before a frame. Spans must be sorted by `at`. */
export function lastStarting<T extends Span>(spans: readonly T[], frame: number): T | undefined {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((spans[middle] as T).at <= frame) low = middle + 1;
    else high = middle;
  }
  return spans[low - 1];
}

function covering<T extends Span>(spans: readonly T[], frame: number): T | undefined {
  const span = lastStarting(spans, frame);
  return span && frame < span.at + span.frames ? span : undefined;
}

export type Place = {
  frame: number;
  segment?: Segment;
  scene?: SceneSpan;
  /** The beat being played. During a gap this is the beat about to start. */
  beat?: BeatSpan;
  /** Frames into the beat. Negative inside its gap. */
  beatOffset?: number;
  shot?: ShotSpan;
};

export function clampFrame(film: Pick<Film, "frames">, frame: number): number {
  return Math.min(Math.max(0, Math.round(frame)), Math.max(0, film.frames - 1));
}

export function segmentAt(film: Film, frame: number): Segment | undefined {
  return covering(film.segments, frame);
}

export function sceneAt(film: Film, frame: number): SceneSpan | undefined {
  return covering(film.scenes, frame);
}

export function beatAt(film: Film, frame: number): BeatSpan | undefined {
  const before = lastStarting(film.beats, frame);
  if (before && frame < before.at + before.frames) return before;
  const next = film.beats[before ? film.beats.indexOf(before) + 1 : 0];
  if (next && frame >= next.at - next.gap) return next;
  // Held frames at the end of a scene still belong to its last beat.
  return before && sceneAt(film, frame)?.id === before.sceneId ? before : undefined;
}

/** Everything that is happening on a frame. */
export function locate(film: Film, frame: number): Place {
  const segment = segmentAt(film, frame);
  const scene = sceneAt(film, frame);
  const beat = beatAt(film, frame);
  const shot =
    film.shots.find((one) => one.id === segment?.shotId) ??
    film.shots.find((one) => frame >= one.at && frame < one.at + one.frames);
  return {
    frame,
    ...(segment && { segment }),
    ...(scene && { scene }),
    ...(beat && { beat, beatOffset: frame - beat.at }),
    ...(shot && { shot }),
  };
}

/** Where a scene, beat or shot is, for looping it or jumping to it. */
export function spanOf(
  film: Film,
  target: { sceneId?: string; beatId?: string; shotId?: string },
): Span | undefined {
  const found =
    film.beats.find((beat) => beat.id === target.beatId) ??
    film.shots.find((shot) => shot.id === target.shotId) ??
    film.scenes.find((scene) => scene.id === target.sceneId);
  return found && { at: found.at, frames: found.frames };
}

/** Every frame where a scene or beat starts, for snapping and skipping. */
export function boundaries(film: Film): number[] {
  const frames = new Set([0, film.frames]);
  for (const scene of film.scenes) frames.add(scene.at);
  for (const beat of film.beats) frames.add(beat.at);
  return [...frames].sort((a, b) => a - b);
}
