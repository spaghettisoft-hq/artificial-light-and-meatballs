import type { Bands, Scenery } from "./paint";
import type { StripView } from "./view";

export type StripPoint = {
  /** Pixels from the top left of the strip. */
  x: number;
  y: number;
  touch: boolean;
};

/** Something a hand has hold of. */
export type StripGrip = {
  /** Leans in while it is held, so a small move is a few frames. */
  isFine?: boolean;
  begin: () => void;
  /** `frames` is how far the hand has gone since it took hold. `free` turns off snapping. */
  move: (to: { point: StripPoint; frames: number; free: boolean; scale: number }) => void;
  /** False when something else took over, such as a second finger. */
  end: (finished: boolean) => void;
};

/** What the strip lends to a tool. */
export type StripSurface = {
  view: StripView;
  bands: Bands;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  isTouch: boolean;
  /** Says something beside the pointer. Nothing takes it away. */
  say: (words: { text: string; x: number; snapped?: boolean } | undefined) => void;
  /** Draws again in the next frame. */
  invalidate: () => void;
};

/**
 * A room's own hands on the strip. The strip looks after pointers, zoom and painting, and asks the
 * tool what can be taken hold of. Without a tool it is only for watching and pausing.
 */
export type StripTool = {
  /** Runs when the strip appears. Returns what to do when it goes. */
  attach: (surface: StripSurface) => () => void;
  /** What is under a pointer. It is asked on every move, so it must not change anything. */
  at: (point: StripPoint) => StripGrip | undefined;
  /** What comes loose when he holds still on the pictures, or pulls straight out of the strip. */
  lift: (point: StripPoint) => StripGrip | undefined;
  /** How many pixels from its place a segment is drawn, while it moves there. */
  offsetOf: (segmentId: string) => number;
  /** Draws over the strip. */
  paint: (scenery: Scenery) => void;
};
