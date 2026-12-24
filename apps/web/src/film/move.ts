import type { Focus, StillPicture } from "./film";
import type { Box } from "./types";

/** Eases out of and into a stop, for a move someone designed. */
function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * The part of the picture in view, as fractions of the frame. `elapsed` is frames since
 * the segment started. Whole numbers are what a render uses. Playback also asks between
 * them, so the move stays smooth on a fast display.
 */
export function boxAt({ move }: StillPicture, elapsed: number): Box {
  if (!move) return { x: 0, y: 0, w: 1, h: 1 };
  const raw = Math.min(1, Math.max(0, (move.offset + elapsed) / Math.max(1, move.frames)));
  const t = move.ease === "smooth" ? smooth(raw) : raw;
  const mix = (from: number, to: number): number => from + (to - from) * t;
  const { from, to } = move;
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    w: mix(from.w, to.w),
    h: mix(from.h, to.h),
  };
}

/** The CSS transform that fills the frame with a box, keeping the picture's shape. */
export function boxTransform({ x, y, w, h }: Box): string {
  const scale = 1 / Math.max(w, h, 0.01);
  const dx = 0.5 - (x + w / 2);
  const dy = 0.5 - (y + h / 2);
  return `scale(${scale.toFixed(5)}) translate(${(dx * 100).toFixed(4)}%, ${(dy * 100).toFixed(4)}%)`;
}

/** Where a cropped picture sits in its frame, for CSS. A renderer crops at the same fractions. */
export const focusAt = ({ x, y }: Focus = { x: 0.5, y: 0.5 }): string => `${(x * 100).toFixed(2)}% ${(y * 100).toFixed(2)}%`;
