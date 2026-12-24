import type { BeatSpan, Film } from "../../film";
import { gapMarks, Snapper } from "./snap";
import type { StripView } from "./view";

/** Something about a beat's timing that can be grabbed: the pause before it, or a voice that does not fit. */
export type Grip = { kind: "gap" | "length"; beat: BeatSpan };

/** Retiming needs at least this many pixels a frame, so the strip leans in. */
const SCALE = 3;
/** A press that moves less than this is a click. */
const SLOP_PIXELS = 3;
/** How quickly the edge catches up when a notch takes hold or lets go. */
const EASE_SECONDS = 0.036;
/** Leaves the same breath after a voice as an automatic length does. */
const BREATH_FRAMES = 8;

export const valueOf = ({ kind, beat }: Grip): number => (kind === "gap" ? beat.gap : beat.frames);

/** The length at which a line's voice just fits, with a breath after it. */
export const fitOf = (beat: BeatSpan): number => beat.frames + (beat.overrun ?? 0) + BREATH_FRAMES;

/**
 * One drag that changes timing. The film only knows whole frames, so the difference
 * between those and the hand goes into the view as a bend. That is what makes the film
 * slide with the hand instead of ticking along behind it.
 */
export class Retimer {
  value: number;
  /** True once the hand has moved enough to mean it. */
  started = false;
  readonly kind: Grip["kind"];
  readonly beatId: string;
  private readonly start: number;
  private readonly back: { scale: number; fitted: boolean };
  private readonly snapper = new Snapper();
  private readonly marks: readonly number[];
  private travel = 0;
  private slop = 0;
  /** Where the edge belongs, in frames, and how far it still has to come. */
  private goal: number;
  private lag = 0;

  constructor(
    private readonly view: StripView,
    film: Film,
    grip: Grip,
    private readonly grabbedAt: number,
  ) {
    this.kind = grip.kind;
    this.beatId = grip.beat.id;
    this.start = valueOf(grip);
    this.value = this.goal = this.start;
    this.back = { scale: view.scale, fitted: view.fitted };
    const voice = grip.beat.frames + (grip.beat.overrun ?? 0);
    this.marks = grip.kind === "gap" ? gapMarks(film.fps) : [voice, voice + BREATH_FRAMES];
  }

  get changed(): boolean {
    return this.value !== this.start;
  }

  get snapped(): boolean {
    return this.started && this.snapper.held !== undefined;
  }

  get moving(): boolean {
    return Math.abs(this.lag) * this.view.scale > 0.1;
  }

  /** Follows the hand. Returns the new whole-frame value when it changes. */
  move(pixels: number, free: boolean): number | undefined {
    if (!this.started) {
      this.slop += pixels;
      if (Math.abs(this.slop) < SLOP_PIXELS) return undefined;
      this.started = true;
      if (this.view.scale < SCALE) this.view.zoomTo(SCALE, this.grabbedAt);
    }
    const scale = Math.max(this.view.scale, SCALE);
    this.travel += pixels / scale;
    const least = this.kind === "gap" ? 0 : 1;
    // Going past the least has to be undone by the same amount, or the edge leaves the hand.
    const wanted = Math.max(least, this.start + this.travel);
    const { goal, snapper } = this;
    const held = snapper.held;
    if (free) snapper.release();
    this.goal = free ? wanted : snapper.snap(wanted, this.marks, scale);
    // Following the hand is exact. Only the pull of a notch is eased.
    if (snapper.held !== held) this.lag += goal - this.goal;
    const whole = Math.max(least, Math.round(this.goal));
    if (whole === this.value) return undefined;
    this.value = whole;
    return whole;
  }

  /** Draws the edge where it belongs. `shown` is the length the film on screen has. */
  tick(seconds: number, shown: number, edge: number): void {
    this.lag *= Math.exp(-seconds / EASE_SECONDS);
    if (!this.moving) this.lag = 0;
    this.view.bend = { from: edge, by: (this.goal + this.lag - shown) * this.view.scale };
  }

  /** Lets go, and leans back out to where the strip was. */
  finish(x: number): void {
    this.view.bend = undefined;
    if (!this.started) return;
    if (this.back.fitted) this.view.fit();
    else this.view.zoomTo(this.back.scale, x);
  }
}
