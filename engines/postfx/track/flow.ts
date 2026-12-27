// Follows something flat through a clip, with nothing but sums: which small patches went where (Lucas and Kanade), and
// which one move of a flat thing most of them agree on. Every frame is held against the one that the director showed, so
// nothing adds up over time and slides away.
import { after, agreed, back, type Homography, moved, type Pair, type Point, SAME, toCorners } from "./homography.ts";
import { at, type Frames, type Gray } from "./image.ts";

export type Pin = { /** Counted from the first of the frames. */ index: number; corners: readonly Point[] };
/** `homography` goes from the thing, 0 to 1 on each side, to pixels. */
export type Found = { homography: Homography; confidence: number; /** It is only where it was last. */ isLost: boolean; spots: Spot[] };
/** `off` is how far from where the homography has it. */
export type Spot = { at: Point; seen: [number, number]; off: [number, number]; isIn: boolean };

/** Half the side of a patch. */
const REACH = 5;
const PATCH: readonly Point[] = Array.from({ length: (2 * REACH + 1) ** 2 }, (_, index) => [(index % (2 * REACH + 1)) - REACH, Math.floor(index / (2 * REACH + 1)) - REACH]);
const MOST_SPOTS = 108;
/** Patches of the surroundings help, as long as they lie on the same thing. */
const AROUND = 0.12;
const CELLS = 6;
/** How far off one patch may be, in pixels of the small frames. */
const NEAR = 1.5;
/** How alike a patch has to be to count at all. */
const ALIKE = 0.7;
/** Below this it isn't followed any more, and is looked for again where it was last. */
const LOST = 0.35;

type Feature = { at: Point; uv: Point; isInside: boolean };

const ramp = (value: number, from: number, to: number): number => Math.min(1, Math.max(0, (value - from) / (to - from)));
const median = (all: readonly number[]): number => all.toSorted((a, b) => a - b)[all.length >> 1] ?? 0;

/** The spots on it that can be told apart from what is next to them, spread over all of it. */
function featuresOf(image: Gray, thing: Homography): Feature[] {
  const inverse = back(thing);
  if (!inverse) return [];
  const edge: Point[] = [[-AROUND, -AROUND], [1 + AROUND, -AROUND], [1 + AROUND, 1 + AROUND], [-AROUND, 1 + AROUND]];
  const outline = edge.map((point) => moved(thing, point));
  const [xs, ys] = [outline.map(([x]) => x), outline.map(([, y]) => y)];
  const border = REACH + 2;
  const [left, right] = [Math.max(border, Math.floor(Math.min(...xs))), Math.min(image.width - 1 - border, Math.ceil(Math.max(...xs)))];
  const [top, bottom] = [Math.max(border, Math.floor(Math.min(...ys))), Math.min(image.height - 1 - border, Math.ceil(Math.max(...ys)))];
  const cells = new Map<string, (Feature & { strength: number })[]>();
  let strongest = 0;
  for (let y = top; y <= bottom; y += 2) {
    for (let x = left; x <= right; x += 2) {
      const uv = moved(inverse, [x, y]);
      if (uv.some((one) => one < -AROUND || one > 1 + AROUND)) continue;
      const strength = cornerness(image, x, y);
      strongest = Math.max(strongest, strength);
      const cell = uv.map((one) => Math.floor(((one + AROUND) / (1 + 2 * AROUND)) * CELLS)).join();
      const isInside = uv.every((one) => one >= 0 && one <= 1);
      const list = cells.get(cell) ?? [];
      list.push({ at: [x, y], uv, isInside, strength });
      cells.set(cell, list);
    }
  }
  // Noise has corners as well, and they are gone in the next frame.
  const least = Math.max(6, strongest * 0.01);
  const perCell = Math.ceil(MOST_SPOTS / (CELLS * CELLS));
  return [...cells.values()].flatMap((all) => {
    const chosen: Feature[] = [];
    for (const { strength, ...one } of all.sort((a, b) => b.strength - a.strength)) {
      if (strength < least || chosen.length === perCell) break;
      if (chosen.every((other) => Math.hypot(other.at[0] - one.at[0], other.at[1] - one.at[1]) >= 4)) chosen.push(one);
    }
    return chosen;
  });
}

/** How much a patch changes in the direction in which it changes least (Shi and Tomasi). */
function cornerness(image: Gray, x: number, y: number): number {
  const { width, data } = image;
  let [xx, xy, yy] = [0, 0, 0];
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      const here = (y + dy) * width + x + dx;
      const gx = ((data[here + 1] ?? 0) - (data[here - 1] ?? 0)) / 2;
      const gy = ((data[here + width] ?? 0) - (data[here - width] ?? 0)) / 2;
      xx += gx * gx;
      xy += gx * gy;
      yy += gy * gy;
    }
  }
  return (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 98;
}

const before = new Float64Array(PATCH.length);
const now = new Float64Array(PATCH.length);

/**
 * How far `to` has to move in `image` until it looks most like `from` in `reference`, and how alike they are then. Light that is
 * brighter or flatter doesn't matter. `from` and `to` are the places of the patch's pixels.
 */
function align(reference: Gray, image: Gray, from: readonly Point[], to: readonly Point[], start: Point): { by: [number, number]; alike: number } | undefined {
  const count = from.length;
  let [mean, power] = [0, 0];
  for (let i = 0; i < count; i++) {
    const [x, y] = from[i] as Point;
    before[i] = at(reference, x, y);
    mean += before[i] ?? 0;
  }
  mean /= count;
  for (let i = 0; i < count; i++) power += ((before[i] ?? 0) - mean) ** 2;
  if (power < count) return undefined;
  let [dx, dy] = start;
  let alike = 0;
  for (let round = 0; round < 10; round++) {
    let [sum, other] = [0, 0];
    for (let i = 0; i < count; i++) {
      const [x, y] = to[i] as Point;
      now[i] = at(image, x + dx, y + dy);
      sum += now[i] ?? 0;
    }
    sum /= count;
    let both = 0;
    for (let i = 0; i < count; i++) {
      const value = (now[i] ?? 0) - sum;
      other += value * value;
      both += value * ((before[i] ?? 0) - mean);
    }
    if (other < 1e-6) return undefined;
    alike = both / Math.sqrt(other * power);
    if (round === 9) break;
    const gain = Math.sqrt(other / power);
    let [xx, xy, yy, ex, ey] = [0, 0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      const [x, y] = to[i] as Point;
      const gx = (at(image, x + dx + 0.5, y + dy) - at(image, x + dx - 0.5, y + dy));
      const gy = (at(image, x + dx, y + dy + 0.5) - at(image, x + dx, y + dy - 0.5));
      const off = ((before[i] ?? 0) - mean) * gain - ((now[i] ?? 0) - sum);
      xx += gx * gx;
      xy += gx * gy;
      yy += gy * gy;
      ex += gx * off;
      ey += gy * off;
    }
    const size = xx * yy - xy * xy;
    if (size < 1e-3 * (xx + yy) ** 2 * 0.01 + 1e-6) return undefined;
    const [sx, sy] = [(yy * ex - xy * ey) / size, (xx * ey - xy * ex) / size];
    // One that jumps out of its own patch has found something else.
    if (Math.hypot(sx, sy) > REACH * 2) return undefined;
    dx += sx;
    dy += sy;
    if (Math.hypot(sx, sy) < 0.01) round = 8;
  }
  return { by: [dx, dy], alike };
}

const around = ([x, y]: Point): Point[] => PATCH.map(([dx, dy]) => [x + dx, y + dy]);
const isOn = ({ width, height }: Gray, [x, y]: Point, border = 2): boolean => x >= border && y >= border && x <= width - 1 - border && y <= height - 1 - border;

/** From one frame to the next, large moves first in the smallest copies. */
function flowOf(levels: readonly Gray[], next: readonly Gray[], points: readonly Point[]): Pair[] {
  return points.flatMap((point) => {
    let by: [number, number] = [0, 0];
    for (let level = levels.length - 1; level >= 0; level--) {
      const [reference, image] = [levels[level], next[level]];
      if (!reference || !image) return [];
      const here = around([(point[0] + 0.5) / 2 ** level - 0.5, (point[1] + 0.5) / 2 ** level - 0.5]);
      const found = align(reference, image, here, here, by);
      // Too small to see there. The next larger copy goes on from what is known.
      if (!found && level > 0) by = [by[0] * 2, by[1] * 2];
      else if (!found || (level === 0 && found.alike < 0.6)) return [];
      else by = level > 0 ? [found.by[0] * 2, found.by[1] * 2] : found.by;
    }
    return [{ from: point, to: [point[0] + by[0], point[1] + by[1]] as Point }];
  });
}

type Held = { homography: Homography; confidence: number; spots: Spot[] };

/** Follows one thing from a pin on, one way through the frames. */
export class Follower {
  private readonly frames: Frames;
  private readonly reference: Gray;
  private readonly thing: Homography;
  private readonly features: Feature[];
  private last: { index: number; held: Held; /** The last one that was sure. */ good: Homography };

  constructor(frames: Frames, pin: Pin) {
    const thing = toCorners(pin.corners);
    if (!thing) throw new Error("A pin has four corners that go around something.");
    this.frames = frames;
    this.thing = thing;
    this.reference = frames.gray(pin.index);
    this.features = featuresOf(this.reference, thing);
    this.last = { index: pin.index, held: this.atPin, good: SAME };
  }

  /** On to a frame, and with that. The first time, the pin itself comes too. */
  *until(end: number): Generator<[index: number, found: Found]> {
    const give = ({ index, held: { homography, confidence, spots } }: Follower["last"]): [number, Found] => [index, { homography: after(homography, this.thing), confidence, isLost: !(confidence >= LOST), spots }];
    yield give(this.last);
    const step = end < this.last.index ? -1 : 1;
    while (this.last.index !== end) {
      const index = this.last.index + step;
      const held = this.next(this.last, index);
      this.last = { index, held, good: held.confidence >= LOST ? held.homography : this.last.good };
      yield give(this.last);
    }
  }

  private get atPin(): Held {
    return { homography: SAME, confidence: 1, spots: this.features.map(({ at: seen, uv }) => ({ at: uv, seen: [...seen], off: [0, 0], isIn: true })) };
  }

  /** From the reference to one frame, starting where it should be. */
  private hold(index: number, guess: Homography): Held {
    const image = this.frames.gray(index);
    const seen = this.features.flatMap((feature) => {
      const place = moved(guess, feature.at);
      return isOn(image, place) ? [{ feature, place }] : [];
    });
    const pairs = seen.map(({ feature, place }) => {
      const from = around(feature.at);
      const found = align(this.reference, image, from, from.map((point) => moved(guess, point)), [0, 0]);
      const isAlike = found !== undefined && found.alike >= ALIKE && Math.hypot(...found.by) <= 10;
      return { feature, alike: found?.alike ?? 0, isAlike, to: [place[0] + (found?.by[0] ?? 0), place[1] + (found?.by[1] ?? 0)] as [number, number] };
    });
    const alike = pairs.filter(({ isAlike }) => isAlike);
    const together = agreed(alike.map(({ feature, to }) => ({ from: feature.at, to })), NEAR, index + 1);
    const inside = seen.filter(({ feature }) => feature.isInside).length;
    if (!together) return { homography: guess, confidence: 0, spots: [] };
    const { homography, isIn } = together;
    const good = new Set(alike.filter((_, one) => isIn[one]));
    const held = [...good].filter(({ feature }) => feature.isInside);
    const whole = this.features.filter(({ isInside }) => isInside).length;
    const confidence = this.isSane(homography)
      ? ramp(held.length / Math.max(1, inside), 0, 0.6) * ramp(median(held.map((one) => one.alike)), 0.6, 0.85) * ramp(held.length, 3, 8) * ramp(inside / Math.max(1, whole), 0.05, 0.25)
      : 0;
    const spots = pairs.map((one): Spot => {
      const [x, y] = moved(homography, one.feature.at);
      return { at: one.feature.uv, seen: one.to, off: [one.to[0] - x, one.to[1] - y], isIn: good.has(one) };
    });
    return { homography, confidence, spots };
  }

  /** Whether something flat could look like that: still seen from its front, and not suddenly of another size. */
  private isSane(homography: Homography): boolean {
    const corners = ([[0, 0], [1, 0], [1, 1], [0, 1]] satisfies Point[]).map((corner) => moved(this.thing, corner as Point));
    const [then, here] = [areaOf(corners), areaOf(corners.map((corner) => moved(homography, corner)))];
    return here > then / 16 && here < then * 16;
  }

  private next(from: { index: number; held: Held; good: Homography }, index: number): Held {
    const { held, good } = from;
    if (held.confidence >= LOST) {
      const points = this.features.map((feature) => moved(held.homography, feature.at)).filter((point) => isOn(this.frames.gray(index), point, REACH));
      const flow = agreed(flowOf(this.frames.levels(from.index), this.frames.levels(index), points), NEAR, index + 1);
      const followed = this.hold(index, flow ? after(flow.homography, held.homography) : held.homography);
      if (followed.confidence >= LOST) return followed;
    }
    const again = this.find(index, good);
    return again && again.confidence >= LOST ? again : { homography: good, confidence: again?.confidence ?? 0, spots: again?.spots ?? [] };
  }

  /** Looks for all of it at once, near where it was last and then farther away, in a small copy. */
  private find(index: number, good: Homography): Held | undefined {
    const [small, image] = [this.frames.levels(index).at(-1), this.frames.gray(index)];
    if (!small) return undefined;
    const size = image.width / small.width;
    const places: Point[] = Array.from({ length: 196 }, (_, one) => [((one % 14) + 0.5) / 14, (Math.floor(one / 14) + 0.5) / 14]);
    const on = places.map((uv) => moved(this.thing, uv));
    const values = on.map(([x, y]) => {
      // As coarse as what it is held against.
      let sum = 0;
      for (const dx of [-0.25, 0.25]) for (const dy of [-0.25, 0.25]) sum += at(this.reference, x + dx * size, y + dy * size);
      return sum / 4;
    });
    const spots = on.map((point) => moved(good, point)).map(([x, y]): Point => [(x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5]);
    const reach = Math.ceil(small.width * 0.35);
    const found: { alike: number; by: Point }[] = [];
    for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) found.push({ alike: likeness(values, spots.map(([x, y]) => (isOn(small, [x + dx, y + dy], 0) ? at(small, x + dx, y + dy) : Number.NaN))), by: [dx, dy] });
    let best: Held | undefined;
    for (const { by: [dx, dy] } of found.filter(({ alike }) => alike > 0.5).sort((a, b) => b.alike - a.alike).slice(0, 3)) {
      const held = this.hold(index, after([1, 0, dx * size, 0, 1, dy * size, 0, 0, 1], good));
      if (held.confidence > (best?.confidence ?? 0)) best = held;
    }
    return best;
  }
}

function likeness(one: readonly number[], other: readonly number[]): number {
  let [count, a, b, aa, bb, ab] = [0, 0, 0, 0, 0, 0];
  for (const [index, y] of other.entries()) {
    if (Number.isNaN(y)) continue;
    const x = one[index] ?? 0;
    count++;
    a += x;
    b += y;
    aa += x * x;
    bb += y * y;
    ab += x * y;
  }
  if (count < one.length / 2) return 0;
  const size = (aa - (a * a) / count) * (bb - (b * b) / count);
  return size > 1 ? (ab - (a * b) / count) / Math.sqrt(size) : 0;
}

const areaOf = (corners: readonly Point[]): number => corners.reduce((sum, [x, y], index) => {
  const [nx, ny] = corners[(index + 1) % corners.length] ?? [0, 0];
  return sum + (x * ny - nx * y) / 2;
}, 0);
