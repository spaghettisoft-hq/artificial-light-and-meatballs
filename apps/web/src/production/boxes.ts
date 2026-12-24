import type { Box } from "../protocol";

/** Tighter than this and a still falls apart. */
const SMALLEST = 0.25;

/** A box has the film's own shape, so its two fractions are always the same. */
export function fit({ x, y, w }: Box): Box {
  const size = Math.min(1, Math.max(SMALLEST, w));
  const place = (at: number): number => round(Math.min(1 - size, Math.max(0, at)));
  return { x: place(x), y: place(y), w: round(size), h: round(size) };
}

export const moved = (box: Box, dx: number, dy: number): Box => fit({ ...box, x: box.x + dx, y: box.y + dy });

/** Pulls one corner. The one across from it stays where it is. */
export function resized({ x, y, w }: Box, corner: Corner, dx: number, dy: number): Box {
  const outX = corner.includes("e") ? dx : -dx;
  const outY = corner.includes("s") ? dy : -dy;
  const room = Math.min(corner.includes("e") ? 1 - x : x + w, corner.includes("s") ? 1 - y : y + w);
  const size = Math.min(room, Math.max(SMALLEST, w + (outX + outY) / 2));
  return fit({ x: corner.includes("e") ? x : x + w - size, y: corner.includes("s") ? y : y + w - size, w: size, h: size });
}

export const CORNERS = ["nw", "ne", "sw", "se"] as const;
export type Corner = (typeof CORNERS)[number];

/** Where a move starts when he hasn't drawn one: all of the frame, then a little closer. */
export const FIRST_MOVE = { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.15, y: 0.12, w: 0.7, h: 0.7 } } as const;

const round = (value: number): number => Math.round(value * 1000) / 1000;
