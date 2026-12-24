import { MARGIN, type Piece, type Place } from "../player/cards/design";
import type { Size } from "./sizes";

/** A box on a design. Like everything about places, it is in hundredths of the short side. */
export type Box = { x: number; y: number; w: number; h: number };
export type Places = Partial<Record<Piece, Place>>;

/** The whole design in the same measure, so one side is always 100. */
export function frameOf({ width, height }: Size): { w: number; h: number } {
  const short = Math.min(width, height) / 100;
  return { w: width / short, h: height / short };
}

/** How far across the room between the margins. Something as wide as the room has nowhere to go. */
const along = (at: number, room: number): number => (room > 0.01 ? ((at - MARGIN) / room) * 100 : 50);

export function toPlace(box: Box, frame: Frame, size?: number): Place {
  const [across, down] = [frame.w - 2 * MARGIN - box.w, frame.h - 2 * MARGIN - box.h];
  return { x: along(box.x, across), y: along(box.y, down), w: box.w, ...(size !== undefined && { size }) };
}

export function toBox({ x, y, w }: Place, h: number, frame: Frame): Box {
  const width = Math.min(w, frame.w - 2 * MARGIN);
  return { x: MARGIN + ((frame.w - 2 * MARGIN - width) * x) / 100, y: MARGIN + ((frame.h - 2 * MARGIN - h) * y) / 100, w: width, h };
}

type Frame = { w: number; h: number };

/**
 * The same place in another shape: the same corner, or the same share of the way across. Something past a
 * margin stays exactly as far past it, because a share of a longer side would push it off the picture.
 */
export function carryBox(place: Place, old: { frame: Frame; h: number }, next: { frame: Frame; h: number }): Box {
  const [was, now] = [toBox(place, old.h, old.frame), toBox(place, next.h, next.frame)];
  const past = (spot: number, before: number, size: number, room: number, after: number, newSize: number, newRoom: number): number =>
    spot < 0 ? before : spot > 100 ? newRoom - newSize - (room - size - before) : after;
  const x = past(place.x, was.x, was.w, old.frame.w, now.x, now.w, next.frame.w);
  const y = past(place.y, was.y, was.h, old.frame.h, now.y, now.h, next.frame.h);
  return keepIn({ ...now, x, y }, next.frame);
}

/** Keeps all of a box on the design. It may touch the edge, for those who want it there. */
export function keepIn(box: Box, frame: Frame): Box {
  const inside = (at: number, size: number, room: number): number => Math.min(Math.max(at, Math.min(0, room - size)), Math.max(0, room - size));
  return { ...box, x: inside(box.x, box.w, frame.w), y: inside(box.y, box.h, frame.h) };
}

const GAP = 2;

/**
 * Moves boxes that landed on each other apart, for a design that changes shape. The ones higher up stay
 * and the lower ones step down. When they run out of room, everything moves up together.
 */
export function apart<T extends string>(boxes: ReadonlyMap<T, Box>, frame: Frame): Map<T, Box> {
  const placed = new Map<T, Box>();
  for (const [name, box] of [...boxes].sort(([, a], [, b]) => a.y - b.y)) {
    let y = box.y;
    for (const other of [...placed.values()].sort((a, b) => a.y - b.y)) {
      const isBeside = box.x >= other.x + other.w || other.x >= box.x + box.w;
      if (!isBeside && y < other.y + other.h + GAP && other.y < y + box.h) y = other.y + other.h + GAP;
    }
    placed.set(name, { ...box, y });
  }
  const over = Math.max(0, ...[...placed.values()].map(({ y, h }) => y + h - (frame.h - MARGIN)));
  if (over === 0) return placed;
  return new Map([...placed].map(([name, box]) => [name, { ...box, y: Math.max(MARGIN * 0.5, box.y - over) }]));
}

export type Guide = { axis: "x" | "y"; at: number };

/** Lines worth stopping at: the margins, the middle, and the edges and middles of the other pieces. */
export function linesFor(others: readonly Box[], frame: Frame): { x: number[]; y: number[] } {
  return {
    x: [MARGIN, frame.w / 2, frame.w - MARGIN, ...others.flatMap(({ x, w }) => [x, x + w / 2, x + w])],
    y: [MARGIN, frame.h / 2, frame.h - MARGIN, ...others.flatMap(({ y, h }) => [y, y + h / 2, y + h])],
  };
}

/** Pulls a box to the nearest line within reach, and says which lines to draw. */
export function snap(box: Box, lines: { x: readonly number[]; y: readonly number[] }, reach: number): { box: Box; guides: Guide[] } {
  const pull = (at: number, size: number, stops: readonly number[]): { by: number; at: number } | undefined => {
    let nearest: { by: number; at: number } | undefined;
    for (const stop of stops) {
      for (const part of [0, 0.5, 1]) {
        const by = stop - (at + size * part);
        if (Math.abs(by) <= reach && Math.abs(by) < Math.abs(nearest?.by ?? Number.POSITIVE_INFINITY)) nearest = { by, at: stop };
      }
    }
    return nearest;
  };
  const [across, down] = [pull(box.x, box.w, lines.x), pull(box.y, box.h, lines.y)];
  return {
    box: { ...box, x: box.x + (across?.by ?? 0), y: box.y + (down?.by ?? 0) },
    guides: [...(across ? [{ axis: "x" as const, at: across.at }] : []), ...(down ? [{ axis: "y" as const, at: down.at }] : [])],
  };
}

export type Corner = "nw" | "ne" | "sw" | "se";

/** Makes a box larger or smaller from one corner. The opposite corner stays, and so does the shape. */
export function resize(box: Box, corner: Corner, dx: number, dy: number, { least, most }: { least: number; most: number }): { box: Box; times: number } {
  const [right, down] = [corner.endsWith("e") ? 1 : -1, corner.startsWith("s") ? 1 : -1];
  // How far the pointer went along the diagonal.
  const reach = (dx * right * box.w + dy * down * box.h) / (box.w ** 2 + box.h ** 2);
  const times = Math.min(most / box.w, Math.max(least / box.w, 1 + reach));
  const [w, h] = [box.w * times, box.h * times];
  return { box: { x: right > 0 ? box.x : box.x + box.w - w, y: down > 0 ? box.y : box.y + box.h - h, w, h }, times };
}
