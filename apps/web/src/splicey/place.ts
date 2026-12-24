/** In pixels of the window. */
export type Box = { x: number; y: number; w: number; h: number };
export type Corner = "bottom-right" | "bottom-left" | "top-right" | "top-left";
type Size = { w: number; h: number };

/** Room between him and what is circled. */
const AIR = 20;
/** From the edges. On the left stands the rail. */
const EDGE = { right: 20, left: 80, top: 64, bottom: 20 };
/** He is at home down on the right, and goes only as far as he has to. */
const CORNERS: readonly Corner[] = ["bottom-right", "bottom-left", "top-right", "top-left"];

const boxAt = (corner: Corner, own: Size, window: Size, ground: number): Box => ({
  x: corner.endsWith("right") ? window.w - own.w - EDGE.right : EDGE.left,
  y: corner.startsWith("bottom") ? window.h - own.h - EDGE.bottom - ground : EDGE.top,
  ...own,
});

/** How much of `a` lies under `b`, in square pixels. */
const over = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Hopping back and forth for a little less is worse than what little it uncovers. */
const WORTH_IT = 0.7;

/**
 * The corner where he covers nothing the director circles, is about to, or should read, or else the least of it.
 * `ground` is how high the film stands along the bottom. From `now` he goes only when that is a lot better.
 */
export function standAt(marks: readonly Box[], own: Size, window: Size, ground = 0, now?: Corner): Corner {
  const around = marks.map(({ x, y, w, h }) => ({ x: x - AIR, y: y - AIR, w: w + 2 * AIR, h: h + 2 * AIR }));
  const covered = (corner: Corner) => around.reduce((sum, mark) => sum + over(mark, boxAt(corner, own, window, ground)), 0);
  const best = CORNERS.reduce((least, corner) => (covered(corner) < covered(least) ? corner : least));
  return now && covered(best) >= WORTH_IT * covered(now) ? now : best;
}
