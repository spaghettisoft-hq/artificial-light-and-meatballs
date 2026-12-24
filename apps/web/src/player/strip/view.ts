/** Room past the last frame when zoomed out, so the end can be grabbed. */
const END_ROOM = 8;
/** Room before the first, so the playhead is never cut in half. */
const START_ROOM = 6;
/** The closest zoom, in pixels a frame. */
const MAX_SCALE = 24;
/** How fast the view settles. Higher is quicker. */
const STIFFNESS = 22;

/**
 * Maps frames to pixels, and eases between zooms. `centered` keeps the playhead still
 * in the middle and moves the film under it, which is how it works under a thumb.
 */
export class StripView {
  width = 1;
  frames = 1;
  centered = false;
  /** Pixels per frame, and the pixel at the left edge. */
  scale = 1;
  scroll = -START_ROOM;
  /** Frames that everything is drawn out of place, while a hand holds the front of a shot. */
  shift = 0;
  /** True while the whole film is meant to fit. Then it refits when the length changes. */
  fitted = true;

  private goalScale = 1;
  private goalScroll = -START_ROOM;
  /** The film position that must not move on screen while zooming, and where it sits. */
  private anchor: { frame: number; x: number } | undefined;

  get fitScale(): number {
    return Math.max(0.0001, (this.width - START_ROOM - END_ROOM) / Math.max(1, this.frames));
  }

  /** Slides everything from a frame onwards by a few pixels, while a pause is being dragged. */
  bend: { from: number; by: number } | undefined;

  toX(frame: number): number {
    const { bend } = this;
    const bent = bend && frame >= bend.from ? bend.by : 0;
    return (frame + this.shift) * this.scale - this.scroll + bent;
  }

  toFrame(x: number): number {
    return (x + this.scroll) / this.scale - this.shift;
  }

  get moving(): boolean {
    return (
      Math.abs(this.goalScale / this.scale - 1) > 0.0005 ||
      Math.abs(this.goalScroll - this.scroll) > 0.05
    );
  }

  resize(width: number, frames: number, hold = false): void {
    const first = this.width === 1;
    this.width = Math.max(1, width);
    this.frames = Math.max(1, frames);
    // A film that got shorter than the strip fills it again, whatever the zoom was.
    if (!hold && (this.fitted || this.goalScale <= this.fitScale)) {
      this.goalScale = this.fitScale;
      this.fitted ||= !this.centered;
    }
    this.goalScroll = this.clampScroll(this.goalScroll, this.goalScale);
    if (first) this.jump();
  }

  /** Zooms by a factor, keeping what is under `x` under `x`. */
  zoomBy(factor: number, x: number): void {
    this.zoomTo(this.goalScale * factor, x);
  }

  zoomTo(scale: number, x: number): void {
    const next = Math.min(MAX_SCALE, Math.max(this.fitScale, scale));
    const frame = this.toFrame(x);
    this.fitted = next <= this.fitScale * 1.001;
    this.goalScale = next;
    this.anchor = { frame, x };
    this.goalScroll = this.clampScroll(frame * next - x, next);
  }

  /** Zooms and moves together, so that a frame lands at `x`. */
  show(frame: number, scale: number, x: number): void {
    const next = Math.min(MAX_SCALE, Math.max(this.fitScale, scale));
    this.fitted = false;
    this.goalScale = next;
    this.goalScroll = this.clampScroll(frame * next - x, next);
    // The one frame that is in the same place before and after. Zooming around it is one smooth move.
    const change = next - this.scale;
    const still = Math.abs(change) > 1e-6 ? (this.goalScroll - this.scroll) / change : frame;
    this.anchor = { frame: still, x: still * this.scale - this.scroll };
  }

  /** Puts a frame at `x` at a given zoom, now. The fingers supply the smoothness. */
  pin(scale: number, frame: number, x: number): void {
    const next = Math.min(MAX_SCALE, Math.max(this.fitScale, scale));
    this.fitted = !this.centered && next <= this.fitScale * 1.001;
    this.goalScale = next;
    this.goalScroll = this.clampScroll(frame * next - x, next);
    this.anchor = undefined;
    this.jump();
  }

  fit(): void {
    this.zoomTo(this.fitScale, 0);
    this.anchor = undefined;
  }

  panBy(pixels: number): void {
    this.anchor = undefined;
    this.goalScroll = this.clampScroll(this.goalScroll + pixels, this.goalScale);
    // Wheels already have momentum of their own. Easing on top would feel like mud.
    this.scroll = this.goalScroll;
  }

  /** Eases a frame into place at `x`. */
  bring(frame: number, x: number): void {
    this.anchor = undefined;
    this.goalScroll = this.clampScroll(frame * this.goalScale - x, this.goalScale);
  }

  /** Puts a frame exactly in the middle, now. */
  centerOn(frame: number): void {
    this.anchor = undefined;
    this.scroll = frame * this.scale - this.width / 2;
    this.goalScroll = frame * this.goalScale - this.width / 2;
  }

  jump(): void {
    this.scale = this.goalScale;
    this.scroll = this.goalScroll;
  }

  /** Moves one step towards the goal. */
  tick(seconds: number): void {
    if (!this.moving) {
      this.jump();
      return;
    }
    const step = 1 - Math.exp(-STIFFNESS * seconds);
    // Zoom is multiplied, so ease its logarithm. Otherwise zooming out lurches.
    this.scale *= (this.goalScale / this.scale) ** step;
    if (this.anchor) {
      const { frame, x } = this.anchor;
      this.scroll = this.clampScroll(frame * this.scale - x, this.scale);
      if (Math.abs(this.goalScale / this.scale - 1) < 0.0005) this.anchor = undefined;
    } else {
      this.scroll += (this.goalScroll - this.scroll) * step;
    }
  }

  private clampScroll(scroll: number, scale: number): number {
    const length = this.frames * scale + END_ROOM;
    if (this.centered) return Math.min(length - this.width / 2, Math.max(-this.width / 2, scroll));
    return Math.max(-START_ROOM, Math.min(length - this.width, scroll));
  }
}
