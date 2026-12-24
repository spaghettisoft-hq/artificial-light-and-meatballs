import type { Film, Picture, Span } from "../../film";
import { lastStarting } from "../../film";
import { type Pass, timeAt } from "../transport";

/** One continuous picture. Sections cut from one file with nothing removed are a single run. */
export type Run = Span & { id: string; picture: Picture };

/** A run on the clock: when it goes up, and where in the run it starts. */
export type Show = {
  run: Run;
  pass: number;
  /** Clock time it should appear. Already past for the one on screen. */
  time: number;
  /** Film position it appears at. */
  from: number;
};

export function runsOf(film: Film): Run[] {
  const runs: Run[] = [];
  for (const { id, at, frames, picture } of film.segments) {
    const last = runs.at(-1);
    if (last && flows(last, picture)) last.frames += frames;
    else runs.push({ id, at, frames, picture });
  }
  return runs;
}

function flows(before: Run, next: Picture): boolean {
  const { picture } = before;
  return (
    picture.type === "video" &&
    next.type === "video" &&
    !picture.hold &&
    !next.hold &&
    picture.assetId === next.assetId &&
    picture.fit === next.fit &&
    picture.focus?.x === next.focus?.x &&
    picture.focus?.y === next.focus?.y &&
    picture.in + before.frames === next.in
  );
}

export function runAt(runs: readonly Run[], position: number): Run | undefined {
  return lastStarting(runs, Math.floor(position)) ?? runs[0];
}

/** What is on screen now, then what comes next, following loops. */
export function showsFrom(
  runs: readonly Run[],
  passes: readonly Pass[],
  position: number,
  count: number,
): Show[] {
  const shows: Show[] = [];
  passes.forEach((pass, order) => {
    if (pass.rate <= 0) return;
    const from = order === 0 ? position : pass.from;
    const first = runAt(runs, from);
    if (!first) return;
    for (let index = runs.indexOf(first); index < runs.length; index++) {
      const run = runs[index] as Run;
      if (shows.length >= count || run.at >= pass.to) return;
      const start = Math.max(run.at, from);
      shows.push({ run, pass: pass.id, time: timeAt(pass, start), from: start });
    }
  });
  return shows;
}

/** The frame of the file that belongs at a film position. */
export function mediaPosition(run: Run, position: number): number {
  if (run.picture.type !== "video") return 0;
  if (run.picture.hold) return run.picture.in;
  const inside = Math.min(Math.max(0, position - run.at), run.frames - 0.001);
  return run.picture.in + inside;
}
