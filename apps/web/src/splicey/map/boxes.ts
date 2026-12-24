import type { Box } from "../place";

export type { Box };

export const isEmptyBox = ({ w, h }: Box): boolean => w <= 0 || h <= 0;
export const area = ({ w, h }: Box): number => Math.max(0, w) * Math.max(0, h);

export function overlap(a: Box, b: Box): Box {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}

/** How much of `a` lies in `b`, from 0 to 1. */
export const share = (a: Box, b: Box): number => (area(a) > 0 ? area(overlap(a, b)) / area(a) : 0);

export const holds = ({ x, y, w, h }: Box, [px, py]: readonly [number, number]): boolean => px >= x && px <= x + w && py >= y && py <= y + h;
