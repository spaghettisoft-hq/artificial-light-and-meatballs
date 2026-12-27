/** Where a flat thing's points go, as nine numbers row by row. The last is 1. */
export type Homography = readonly [number, number, number, number, number, number, number, number, number];
export type Point = readonly [number, number];
export type Pair = { from: Point; to: Point };

export const SAME: Homography = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function moved([a, b, c, d, e, f, g, h, i]: Homography, [x, y]: Point): [number, number] {
  const w = g * x + h * y + i;
  return [(a * x + b * y + c) / w, (d * x + e * y + f) / w];
}

/** First `inner`, then `outer`. */
export function after(outer: Homography, inner: Homography): Homography {
  const cell = (row: number, column: number): number => [0, 1, 2].reduce((sum, at) => sum + (outer[row * 3 + at] ?? 0) * (inner[at * 3 + column] ?? 0), 0);
  return scaled([cell(0, 0), cell(0, 1), cell(0, 2), cell(1, 0), cell(1, 1), cell(1, 2), cell(2, 0), cell(2, 1), cell(2, 2)]);
}

/** The way back, or nothing when there is none. */
export function back([a, b, c, d, e, f, g, h, i]: Homography): Homography | undefined {
  const [x, y, z] = [e * i - f * h, f * g - d * i, d * h - e * g];
  const size = a * x + b * y + c * z;
  // Asked this way round, so that a number that isn't one is no way back either.
  if (!(Math.abs(size) >= 1e-14)) return undefined;
  return finite(scaled([x, c * h - b * i, b * f - c * e, y, a * i - c * g, c * d - a * f, z, b * g - a * h, a * e - b * d]));
}

const finite = (all: Homography): Homography | undefined => (all.every((one) => Number.isFinite(one)) ? all : undefined);

function scaled(all: readonly number[]): Homography {
  const last = all[8] || 1;
  return all.map((one) => one / last) as unknown as Homography;
}

/** The one that takes four corners, in order, from the unit square to there. */
export const toCorners = (corners: readonly Point[]): Homography | undefined => {
  const unit: Point[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  return fitted(unit.flatMap((from, index) => (corners[index] ? [{ from, to: corners[index] }] : [])));
};

/** The one that fits these best, by least squares. Nothing with fewer than four, or when they lie on one line. */
export function fitted(pairs: readonly Pair[]): Homography | undefined {
  if (pairs.length < 4) return undefined;
  // Around 0 and about 1 in size, so that no number in the sums is much larger than the others.
  const [to0, from0] = [evenedOut(pairs.map(({ to }) => to)), evenedOut(pairs.map(({ from }) => from))];
  if (!to0 || !from0) return undefined;
  const sums = Array.from({ length: 8 }, () => new Float64Array(9));
  const add = (row: readonly number[]): void => {
    for (let i = 0; i < 8; i++) for (let j = 0; j < 9; j++) (sums[i] as Float64Array)[j] = (sums[i]?.[j] ?? 0) + (row[i] ?? 0) * (row[j] ?? 0);
  };
  for (const { from, to } of pairs) {
    const [x, y] = moved(from0, from);
    const [u, v] = moved(to0, to);
    add([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    add([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const found = solved(sums);
  const home = back(to0);
  return found && home && finite(after(home, after([...found, 1] as unknown as Homography, from0)));
}

function evenedOut(points: readonly Point[]): Homography | undefined {
  const middle = [0, 1].map((axis) => points.reduce((sum, point) => sum + (point[axis] ?? 0), 0) / points.length);
  const [mx = 0, my = 0] = middle;
  const spread = points.reduce((sum, [x, y]) => sum + Math.hypot(x - mx, y - my), 0) / points.length;
  if (!(spread > 1e-12)) return undefined;
  const size = Math.SQRT2 / spread;
  return [size, 0, -size * mx, 0, size, -size * my, 0, 0, 1];
}

/** Gauss, with the largest number of each column first. */
function solved(rows: Float64Array[]): number[] | undefined {
  const size = rows.length;
  for (let column = 0; column < size; column++) {
    let best = column;
    for (let row = column + 1; row < size; row++) if (Math.abs(rows[row]?.[column] ?? 0) > Math.abs(rows[best]?.[column] ?? 0)) best = row;
    const [pivot, other] = [rows[best], rows[column]];
    if (!pivot || !other || !(Math.abs(pivot[column] ?? 0) >= 1e-10)) return undefined;
    rows[best] = other;
    rows[column] = pivot;
    for (let row = 0; row < size; row++) {
      const line = rows[row];
      if (row === column || !line) continue;
      const times = (line[column] ?? 0) / (pivot[column] ?? 1);
      if (times !== 0) for (let at = column; at <= size; at++) line[at] = (line[at] ?? 0) - times * (pivot[at] ?? 0);
    }
  }
  return rows.map((row, at) => (row[size] ?? 0) / (row[at] ?? 1));
}

/** Chance that is the same every time. */
function dice(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

const TRIES = 200;

/** The one that most of them agree on (RANSAC), and which those are. `near` is how far off one may be. */
export function agreed(pairs: readonly Pair[], near: number, seed = 1): { homography: Homography; isIn: boolean[] } | undefined {
  if (pairs.length < 4) return undefined;
  const roll = dice(seed);
  const isNear = (homography: Homography) => ({ from, to }: Pair): boolean => {
    const [x, y] = moved(homography, from);
    return Math.hypot(x - to[0], y - to[1]) <= near;
  };
  let [best, most]: [boolean[] | undefined, number] = [undefined, 3];
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const four = new Set<number>();
    while (four.size < 4) four.add(Math.floor(roll() * pairs.length));
    const homography = fitted([...four].flatMap((at) => pairs[at] ?? []));
    if (!homography) continue;
    const isIn = pairs.map(isNear(homography));
    const count = isIn.filter(Boolean).length;
    if (count > most) [best, most] = [isIn, count];
    if (count === pairs.length) break;
  }
  for (let round = 0; best && round < 3; round++) {
    const homography = fitted(pairs.filter((_, at) => best?.[at]));
    if (!homography) return undefined;
    const isIn = pairs.map(isNear(homography));
    if (round === 2 || isIn.every((one, at) => one === best?.[at])) return { homography, isIn };
    if (isIn.filter(Boolean).length < 4) return undefined;
    best = isIn;
  }
  return undefined;
}
