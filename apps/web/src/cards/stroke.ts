import type { Mark, Point } from "./note";

/** Finer than anybody can draw, and a mark stays small enough to keep many times a second. */
const FINE = 0.0015;
/** A hand rarely closes a circle, or goes on past where it began. This near to there is once around, against how large it is. */
const OPEN = 0.4;
/** How much of its box a circle has inside. A real one has three quarters, and a line there and back nothing. */
const INSIDE = 0.4;
/** How much of an arrow may be its head. */
const HEAD = 0.45;
/** How straight its shaft has to be: the way as the crow flies, against the way he drew. */
const STRAIGHT = 0.82;
/** Around the tip of an arrow. What it points at lies there. */
const TIP = 0.06;

/** What he drew, from where the pen went. `ratio` is the picture's width over its height. */
export function shapeOf(points: readonly Point[], ratio: number): Pick<Mark, "shape" | "box"> {
  const far = ([ax, ay]: Point, [bx, by]: Point): number => Math.hypot((ax - bx) * ratio, ay - by);
  const [first = [0, 0]] = points;
  const end = points.at(-1) ?? first;
  const length = points.reduce((sum, each, index) => sum + far(points[index - 1] ?? each, each), 0);
  const box = boxAround(points);
  const size = Math.hypot(box.w * ratio, box.h);
  const back = Math.min(...points.slice(Math.floor(points.length / 2)).map((each) => far(first, each)));
  if (back <= OPEN * size && inside(points) > INSIDE * box.w * box.h) return { shape: "circle", box };
  const tipAt = points.reduce((best, each, index) => (far(first, each) > far(first, points[best] ?? first) ? index : best), 0);
  const tip = points[tipAt] ?? end;
  const shaft = points.slice(0, tipAt + 1).reduce((sum, each, index) => sum + far(points[index - 1] ?? each, each), 0);
  if (length > 0 && far(first, tip) >= STRAIGHT * shaft && length - shaft <= HEAD * length) {
    return { shape: "arrow", box: { x: tip[0] - TIP / 2, y: tip[1] - (TIP * ratio) / 2, w: TIP, h: TIP * ratio } };
  }
  return { shape: "scribble", box };
}

/** The area that a line goes around, once its ends are joined. */
function inside(points: readonly Point[]): number {
  return Math.abs(points.reduce((sum, [x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length] ?? [x, y];
    return sum + x * ny - nx * y;
  }, 0)) / 2;
}

function boxAround(points: readonly Point[]): Mark["box"] {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Fewer points for the same line. What lies between two of them is nearly straight. */
export function thin(points: readonly Point[]): Point[] {
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last || points.length < 3) return points.map(rounded);
  let [worst, at] = [0, 0];
  points.forEach((each, index) => {
    const off = offLine(each, first, last);
    if (off > worst) [worst, at] = [off, index];
  });
  if (worst <= FINE) return [rounded(first), rounded(last)];
  return [...thin(points.slice(0, at + 1)).slice(0, -1), ...thin(points.slice(at))];
}

function offLine([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const long = Math.hypot(bx - ax, by - ay);
  if (long === 0) return Math.hypot(x - ax, y - ay);
  const along = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / long ** 2));
  return Math.hypot(x - ax - along * (bx - ax), y - ay - along * (by - ay));
}

const rounded = ([x, y]: Point): Point => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4];

/** The units a mark is drawn in. It is as wide as its picture, whatever size that is. */
export const UNITS = 1000;

/** A mark as a path, and where it begins. An arrow gets a head when he drew none. */
export function lineOf({ shape, points, box }: Pick<Mark, "shape" | "points" | "box">, ratio: number): { path: string; at: Point } | undefined {
  const at = ([x, y]: Point): Point => [x * UNITS, (y * UNITS) / ratio];
  const all = points.map(at);
  const [first] = all;
  if (!first) return undefined;
  const head = shape === "arrow" ? headOf(all, at([box.x + box.w / 2, box.y + box.h / 2])) : "";
  return { path: `M${all.map((each) => each.join(" ")).join("L")}${head}`, at: first };
}

/** The head of an arrow, as he would draw it, back from the tip along the way he came. */
function headOf(points: readonly Point[], [tx, ty]: Point): string {
  const [ex, ey] = points.at(-1) ?? [tx, ty];
  if (Math.hypot(ex - tx, ey - ty) > 8) return "";
  const before = points.findLast(([x, y]) => Math.hypot(x - tx, y - ty) > 30) ?? points[0] ?? [tx, ty];
  const way = Math.atan2(ty - before[1], tx - before[0]);
  const side = (turn: number): string => `${tx - Math.cos(way + turn) * 18} ${ty - Math.sin(way + turn) * 18}`;
  return `M${side(-0.5)}L${tx} ${ty}L${side(0.5)}`;
}

const NAMES: Record<Mark["shape"], string> = { circle: "a circle around something", arrow: "an arrow to something", scribble: "a line over something" };

/** What a mark is and where, for somebody who can't see the picture. */
export function wordsFor({ shape, box }: Pick<Mark, "shape" | "box">): string {
  const third = (at: number, low: string, high: string) => (at < 1 / 3 ? low : at > 2 / 3 ? high : "");
  const place = [third(box.y + box.h / 2, "at the top", "at the bottom"), third(box.x + box.w / 2, "on the left", "on the right")].filter(Boolean);
  return `${NAMES[shape]} ${place.length > 0 ? place.join(", ") : "in the middle"} of the picture`;
}
