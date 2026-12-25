import { boxAt, type Film, lastStarting } from "../film";
import type { Box } from "../protocol";
import { fit } from "../production/boxes";
import type { Store } from "../store";

type Point = { x: number; y: number };

const ALL: Box = { x: 0, y: 0, w: 1, h: 1 };
/** How much of the picture is left at the end of the move. */
const CLOSE = 0.45;
/** One second. */
export const LONGER_FRAMES = 24;

/**
 * Where a point on the screen is in the picture, both as fractions. On a frame where the camera is in already, only
 * a part of the picture is on the screen.
 */
export function pointIn(film: Film | undefined, frame: number, { x, y }: Point): Point {
  const segment = film && lastStarting(film.segments, frame);
  const view = segment?.picture.type === "still" ? boxAt(segment.picture, frame - segment.at) : ALL;
  // The frame is filled by the larger side of the box, around its middle.
  const size = Math.max(view.w, view.h);
  return { x: view.x + view.w / 2 + (x - 0.5) * size, y: view.y + view.h / 2 + (y - 0.5) * size };
}

/** The camera starts on all of the picture and goes to this point of it. ALM does that by itself, with no model and no job. */
export function moveIn(store: Store, beatId: string, { x, y }: Point): void {
  const to = fit({ x: x - CLOSE / 2, y: y - CLOSE / 2, w: CLOSE, h: CLOSE });
  store.change("Move in on it", (tx) => tx.patch("beat", beatId, { move: { from: ALL, to } }));
}

export function holdLonger(store: Store, beatId: string, now: number): void {
  store.change("Hold it longer", (tx) => tx.patch("beat", beatId, { advance: { type: "frames", frames: now + LONGER_FRAMES } }));
}
