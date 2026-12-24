import { beatAt, type Film } from "../film";
import type { FilmPlayer } from "./player";

export type GapChange = {
  beatId: string;
  gapFrames: number;
  /** False while a drag is still moving. Show it, but do not save it. */
  done: boolean;
};

/** A line whose voice did not fit, given a new length. */
export type LengthChange = { beatId: string; frames: number; done: boolean };

export const TRIM_FRAMES = 2;
const REPLAY_SECONDS = 2;

/**
 * The `,` and `.` keys: trims the pause before the current beat, then plays from two
 * seconds before so the change is heard at once. While that replay runs, more presses
 * keep working on the same beat, even though the playhead has moved back to an earlier one.
 */
export class GapTrimmer {
  private last: { beatId: string } | undefined;

  constructor(private readonly player: FilmPlayer) {}

  trim(frames: number, onGap: (change: GapChange) => void): void {
    const { film } = this.player.getState();
    const beat = film && this.target(film);
    if (!film || !beat) return;
    const gapFrames = Math.max(0, beat.gap + frames);
    this.last = { beatId: beat.id };
    if (gapFrames !== beat.gap) onGap({ beatId: beat.id, gapFrames, done: true });
    // The edit may have been refused, or may arrive on the next render. The gap starts in the
    // same place either way, so count back from there.
    this.player.playFrom(beat.at - beat.gap, REPLAY_SECONDS);
  }

  private target(film: Film): Film["beats"][number] | undefined {
    const { frame } = this.player;
    const held = film.beats.find((beat) => beat.id === this.last?.beatId);
    if (held) {
      const early = held.at - held.gap - (REPLAY_SECONDS + 0.5) * film.fps;
      if (frame >= early && frame < held.at + held.frames) return held;
    }
    return beatAt(film, frame);
  }
}
