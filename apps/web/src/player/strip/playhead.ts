import type { Snapper } from "./snap";
import type { StripView } from "./view";

/** How long a jump takes to catch up, as a time constant. Most of it is over in 100 ms. */
const CATCH_UP_SECONDS = 0.045;
/** A thumb expects what a phone does. A mouse flick should stop sooner. */
const THUMB_SECONDS = 0.42;
const MOUSE_SECONDS = 0.26;
const SPRING_BACK_SECONDS = 0.085;
/** A glide ends after this many time constants. Left alone it would creep for ever. */
const GLIDE_LENGTH = 3.4;
const GLIDE_REST = Math.exp(-GLIDE_LENGTH);
/** A flick lands on a mark this close to where it would have stopped. */
const LANDING_PIXELS = 18;
/** Past either end the film pulls back, and never moves more than this. */
const RUBBER_PIXELS = 90;

type Coast = { from: number; to: number; seconds: number; elapsed: number };

/**
 * Where the playhead is drawn. The picture always jumps at once. The line follows
 * through `lag`, a distance that melts away, so a snap or a click has weight without
 * ever holding the picture up.
 */
export class Playhead {
  /** The exact place in the film, between frames too. */
  frame = 0;
  private lag = 0;
  private coasting: Coast | undefined;

  constructor(private readonly view: StripView) {}

  get moving(): boolean {
    return Math.abs(this.lag) > 0.2 || this.coasting !== undefined;
  }

  get isCoasting(): boolean {
    return this.coasting !== undefined;
  }

  /** Where the film sits under a playhead that stays in the middle. */
  get drawn(): number {
    return this.frame + this.lag / this.view.scale;
  }

  get x(): number {
    return this.view.toX(this.frame) + this.lag;
  }

  /** Is simply there now, such as during playback or after an edit. */
  place(frame: number): void {
    this.frame = frame;
  }

  /** Goes there with a little weight. */
  jump(frame: number, instant = false): void {
    const { view } = this;
    if (!instant) {
      const pixels = (this.frame - frame) * view.scale + this.lag;
      // From far away, arrive from the edge. Crossing the whole film would be a blur.
      this.lag = Math.min(view.width, Math.max(-view.width, pixels));
    } else {
      this.lag = 0;
    }
    this.frame = frame;
  }

  stop(): void {
    this.coasting = undefined;
  }

  /**
   * Carries on after a flick. It knows from the start where it will stop, so it eases into
   * a mark instead of stopping short and then being pulled.
   */
  flick(pixelsPerSecond: number, last: number, marks: readonly number[], snap: Snapper, thumb: boolean): void {
    const { view } = this;
    const seconds = thumb ? THUMB_SECONDS : MOUSE_SECONDS;
    const free = this.frame + (pixelsPerSecond * seconds) / view.scale;
    const inside = Math.min(last, Math.max(0, free));
    const near = snap.nearest(inside, marks, LANDING_PIXELS / view.scale);
    const to = Math.min(last, near ?? Math.round(inside));
    // Leaves the hand at exactly the speed the hand had, however near the landing is.
    const own = Math.abs(((to - this.frame) * view.scale) / pixelsPerSecond);
    this.coast(to, Math.min(seconds * 1.3, Math.max(SPRING_BACK_SECONDS, own)));
  }

  /** Lets go of a film that was pulled past its end. */
  springBack(last: number): void {
    this.coast(Math.min(last, Math.max(0, this.frame)), SPRING_BACK_SECONDS);
  }

  private coast(to: number, seconds: number): void {
    this.coasting = { from: this.frame, to, seconds, elapsed: 0 };
  }

  /** Moves one step. Returns the frame to show while it is coasting. */
  tick(seconds: number): number | undefined {
    this.lag *= Math.exp(-seconds / CATCH_UP_SECONDS);
    if (Math.abs(this.lag) <= 0.2) this.lag = 0;
    const { coasting } = this;
    if (!coasting) return undefined;
    coasting.elapsed += seconds;
    const along = coasting.elapsed / coasting.seconds;
    const left = (Math.exp(-along) - GLIDE_REST) / (1 - GLIDE_REST);
    this.frame = coasting.to + (coasting.from - coasting.to) * Math.max(0, left);
    if (along >= GLIDE_LENGTH) this.coasting = undefined;
    return this.frame;
  }

  /** Follows a thumb past the end of the film, harder and harder to pull. */
  rubber(frame: number, last: number): number {
    const { scale } = this.view;
    const over = frame < 0 ? frame : frame > last ? frame - last : 0;
    if (over === 0) return frame;
    const pixels = Math.abs(over) * scale;
    const give = RUBBER_PIXELS * (1 - 1 / (pixels / (RUBBER_PIXELS * 1.8) + 1));
    return (over < 0 ? 0 : last) + (Math.sign(over) * give) / scale;
  }
}
