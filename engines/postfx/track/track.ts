import type { TrackOrder } from "../order.ts";
import type { LogoFrame, LogoTrack } from "./artifacts.ts";
import { Follower, type Found, type Pin } from "./flow.ts";
import { type Homography, moved, type Point, SAME, toCorners } from "./homography.ts";
import { Frames } from "./image.ts";
import { lookOf, meshOf, type Reference, referenceOf } from "./looks.ts";

/** Hears after every few frames how many are done, and gives whoever listens a moment to pass it on. */
export type Heard = (done: number) => void | Promise<void>;
/** This often, so that nobody takes a long clip for one that hangs. */
const FEW = 12;

/**
 * Whoever can follow something flat through a clip. ALM has one of its own, which works everywhere and needs no model. A tool
 * pack can bring another one, such as SAM 2.1, TAPIR or OpenCV, as long as it gives the same answer.
 */
export type Tracker = {
  id: string;
  /** What its code and its model are under, by their SPDX names. */
  licenses: readonly string[];
  follow: (frames: Frames, order: Pick<TrackOrder, "first" | "pins">, heard?: Heard) => LogoFrame[] | Promise<LogoFrame[]>;
};

/** What a commercial can be made with, code and weights alike. */
const CLEAN = ["Apache-2.0", "MIT"];
/** Two ways to the same frame that are farther apart than this can't both be right, as a share of the thing. */
const APART = 0.06;
const UNIT: readonly Point[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

const OWN: Tracker = { id: "alm-flow", licenses: ["MIT"], follow: followLogo };
export const OWN_TRACKER = OWN.id;
const trackers = new Map([[OWN.id, OWN]]);

/** Lets one of a tool pack follow. One that nobody may make a commercial with is refused, whoever brings it. */
export function addTracker(tracker: Tracker): void {
  const other = tracker.licenses.find((license) => !CLEAN.includes(license));
  if (tracker.licenses.length === 0 || other !== undefined) throw new Error(`${tracker.id} is under ${other ?? "no license"}, so ALM doesn't use it. It takes ${CLEAN.join(" and ")}.`);
  trackers.set(tracker.id, tracker);
}

export async function track(order: TrackOrder, rgb: Uint8Array, heard?: Heard): Promise<LogoTrack> {
  const tracker = trackers.get(order.tracker);
  if (!tracker) throw new Error(`Nobody here is called ${order.tracker}.`);
  const frames = new Frames(order, rgb);
  if (frames.count !== order.frames) throw new Error(`${frames.count} frames came, and not ${order.frames}.`);
  return { version: 1, tracker: tracker.id, frames: await tracker.follow(frames, order, heard) };
}

const cornersOf = (homography: Homography): [number, number][] => UNIT.map((corner) => moved(homography, corner));

/** Follows it from each pin to the next and back, and says of each frame how sure it is. */
async function followLogo(frames: Frames, { first, pins }: Pick<TrackOrder, "first" | "pins">, heard?: Heard): Promise<LogoFrame[]> {
  const { width, height } = frames.size;
  // Corners are shares of the picture, and a pixel's number is its middle.
  const all = pins.map(({ frame, corners }): Pin => ({ index: frame - first, corners: corners.map(([x, y]): Point => [x * width - 0.5, y * height - 0.5]) }));
  if (all.length === 0 || all.some(({ index }) => index < 0 || index >= frames.count)) throw new Error("A pin is on a frame that isn't there.");
  const ways: Way[] = [];
  let done = 0;
  const count = (): void | Promise<void> => (++done % FEW === 0 ? heard?.(done) : undefined);
  /** Up to the next pin, and past it when nobody could see the thing there. A pin that lies on a hand knows nothing of what comes after. */
  const go = async (from: number, step: 1 | -1): Promise<void> => {
    const pin = all[from];
    if (!pin) return;
    const way: Way = { pin, found: new Map(), isOdd: false };
    const follower = new Follower(frames, pin);
    for (let at = from + step; ; at += step) {
      const next = all[at];
      const until = next?.index ?? (step === 1 ? frames.count - 1 : 0);
      for (const [index, one] of follower.until(until)) {
        way.found.set(index, one);
        await count();
      }
      const seen = next && way.found.get(next.index);
      if (next && seen && seen.confidence >= USABLE) way.isOdd = !(apartIn(next.corners, cornersOf(seen.homography)) <= APART);
      if (!next || !seen || seen.confidence >= USABLE) break;
    }
    ways.push(way);
  };
  for (const at of all.keys()) {
    await go(at, 1);
    await go(at, -1);
  }

  const decided = Array.from({ length: frames.count }, (_, index) => decide(index, ways));
  const references = new Map<Pin, Reference>();
  const lookLike = (pin: Pin): Reference => {
    const sure = decided.flatMap((one, index) => (one.pin === pin && one.confidence >= USABLE * 2 ? [{ index, homography: one.homography }] : []));
    const known = references.get(pin) ?? referenceOf(frames, { index: pin.index, homography: toCorners(pin.corners) ?? SAME }, sure);
    references.set(pin, known);
    return known;
  };
  const seen: LogoFrame[] = [];
  for (const [index, { homography, confidence, isLost, spots, pin }] of decided.entries()) {
    const look = lookOf(frames, index, homography, lookLike(pin));
    seen.push({
      frame: first + index,
      confidence,
      ...(isLost && { isLost }),
      homography: inShares(homography, width, height),
      mesh: meshOf(spots).flatMap(([x, y]) => [x / width, y / height]),
      light: [...look.light],
      plate: [...look.plate],
      blur: look.blur,
      grain: look.grain,
      matte: Buffer.from(look.matte).toString("base64"),
      points: spots.map(({ seen: [x, y], isIn }) => ({ at: [(x + 0.5) / width, (y + 0.5) / height], isIn })),
    });
    await count();
  }
  return seen;
}

/** `isOdd` when it led somewhere else than where the director then showed it. */
type Way = { pin: Pin; found: Map<number, Found>; isOdd: boolean };
type Decided = Found & { pin: Pin };

/** Below this, nobody goes by it. The one that follows gives up there as well. */
const USABLE = 0.35;
/** How sure anybody can be of two things that can't both be right. */
const TORN = 0.2;

/** How far two of them are from each other at most, as a share of how long the first one is. */
function apartIn(one: readonly Point[], other: readonly Point[]): number {
  const size = Math.max(...one.map(([x, y], at) => Math.hypot(x - (one[(at + 1) % 4]?.[0] ?? 0), y - (one[(at + 1) % 4]?.[1] ?? 0))));
  return Math.max(...one.map(([x, y], at) => Math.hypot(x - (other[at]?.[0] ?? 0), y - (other[at]?.[1] ?? 0)))) / size;
}

/** Where it is, from the pin before and the pin after. The nearer one counts more, and the surer one too. */
function decide(index: number, ways: readonly Way[]): Decided {
  const all = ways.flatMap(({ pin, found, isOdd }) => {
    const one = found.get(index);
    return one ? [{ ...one, pin, isOdd }] : [];
  });
  const shown = all.find(({ pin }) => pin.index === index);
  // The director's own word.
  if (shown) return { ...shown, confidence: 1, isLost: false };
  const far = ({ pin }: Decided): number => Math.abs(pin.index - index);
  /** From the nearest pin on one side that still knows where it is. */
  const from = (isThere: (pin: Pin) => boolean) => all.filter((one) => one.confidence >= USABLE && isThere(one.pin)).toSorted((a, b) => far(a) - far(b))[0];
  const [one, other] = [from((pin) => pin.index < index), from((pin) => pin.index > index)].filter((found) => found !== undefined);
  if (!one) {
    const [best] = all.toSorted((a, b) => b.confidence - a.confidence || far(a) - far(b));
    if (!best) throw new Error("Every frame is followed from a pin.");
    return best;
  }
  if (!other) return one.isOdd ? { ...one, confidence: Math.min(one.confidence, TORN), isLost: true } : one;
  const [a, b] = [cornersOf(one.homography), cornersOf(other.homography)];
  const way = far(one) / (far(one) + far(other));
  const share = ((1 - way) * one.confidence) / ((1 - way) * one.confidence + way * other.confidence);
  const sure = Math.max(one.confidence, other.confidence);
  const between = toCorners(a.map(([x, y], at): Point => [x * share + (b[at]?.[0] ?? 0) * (1 - share), y * share + (b[at]?.[1] ?? 0) * (1 - share)]));
  // Asked this way round, so that a distance that isn't a number is too far.
  const isTorn = !between || !(apartIn(a, b) <= APART);
  return { ...one, homography: between ?? one.homography, confidence: isTorn ? Math.min(sure, TORN) : sure, isLost: isTorn };
}

/** The same from pixels to shares of the picture. */
function inShares([a, b, c, d, e, f, g, h, i]: Homography, width: number, height: number): Homography {
  return [(a + 0.5 * g) / width, (b + 0.5 * h) / width, (c + 0.5 * i) / width, (d + 0.5 * g) / height, (e + 0.5 * h) / height, (f + 0.5 * i) / height, g, h, i];
}
