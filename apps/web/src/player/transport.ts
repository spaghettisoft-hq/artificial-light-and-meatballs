import type { Film, Span } from "../film";

/**
 * One unbroken run of playback at one speed. Clock time and film position are tied
 * together only here, so picture and sound can never disagree.
 */
export type Pass = {
  id: number;
  /** Clock time at which `from` is on screen. */
  start: number;
  from: number;
  /** Where it stops: just past the last frame, or the first frame when reversing. */
  to: number;
  /** 1 is normal speed. Negative runs backwards. */
  rate: number;
  fps: number;
  /** What happens at `to`. */
  then: "loop" | "end" | "wait";
};

let nextPass = 1;

export function makePass(pass: Omit<Pass, "id">): Pass {
  return { id: nextPass++, ...pass };
}

export function passEnd(pass: Pass): number {
  return pass.start + (pass.to - pass.from) / (pass.fps * pass.rate);
}

/** Clock time at which a film position is reached. */
export function timeAt(pass: Pass, position: number): number {
  return pass.start + (position - pass.from) / (pass.fps * pass.rate);
}

export function positionAt(pass: Pass, time: number): number {
  const raw = pass.from + (time - pass.start) * pass.fps * pass.rate;
  return pass.rate > 0
    ? Math.min(pass.to, Math.max(pass.from, raw))
    : Math.max(pass.to, Math.min(pass.from, raw));
}

export type PassOptions = {
  range: Span;
  looping: boolean;
  waitForCues: boolean;
};

/** Plans playback from a position up to the next thing that interrupts it. */
export function planPass(
  film: Film,
  from: number,
  start: number,
  rate: number,
  { range, looping, waitForCues }: PassOptions,
): Pass {
  const base = { start, from, rate, fps: film.fps };
  const first = range.at;
  const last = range.at + range.frames;
  if (rate < 0) return makePass({ ...base, to: Math.min(from, first), then: "end" });
  const cue = waitForCues ? film.cues.find(({ at }) => at + 1 > from && at < last) : undefined;
  if (cue) return makePass({ ...base, to: cue.at + 1, then: "wait" });
  return makePass({ ...base, to: Math.max(from, last), then: looping ? "loop" : "end" });
}
