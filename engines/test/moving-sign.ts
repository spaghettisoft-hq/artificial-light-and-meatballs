import type { Pixels, Size } from "../postfx/order.ts";
import { back, moved, type Point, toCorners } from "../postfx/track/homography.ts";
import { chance, cloudsAt } from "../postfx/noise.ts";

export type Place = readonly [Point, Point, Point, Point];
export type Hand = { x: number; y: number; w: number; h: number };
export type SignFilm = Size & {
  frames: number;
  /** Where the sign is, as shares of the picture. */
  place: (frame: number) => Place;
  /** Something in front of all of it, as shares of the picture. */
  hand?: (frame: number) => Hand | undefined;
  light?: (frame: number) => number;
  grain?: number;
};

const INK = [38, 40, 52];
const BOARD = [214, 196, 160];

/** Old words made of blocks, always the same ones. They stay away from the edges. */
function onSign(u: number, v: number): readonly number[] {
  const [column, row] = [Math.floor(((u - 0.14) / 0.72) * 14), Math.floor(((v - 0.22) / 0.56) * 5)];
  const isInk = column >= 0 && column < 14 && row >= 0 && row < 5 && chance(column, row, 77)[0] > 0.52;
  return isInk ? INK : BOARD;
}

const walls = new Map<string, Float32Array>();
/** What is behind it, which never moves. */
function wallOf({ width, height }: Size): Float32Array {
  const known = walls.get(`${width}x${height}`);
  const wall = known ?? Float32Array.from({ length: width * height * 3 }, (_, at) => 60 + 90 * cloudsAt((Math.floor(at / 3) % width) / 40, Math.floor(at / 3 / width) / 40, (at % 3) * 7.3, 5));
  walls.set(`${width}x${height}`, wall);
  return wall;
}

/** One frame of a film with a sign in it that moves over a wall. Everything is made in here, so nobody has to bring a file. */
export function signFrame({ width, height, place, hand, light = () => 1, grain = 1 }: SignFilm, frame: number): Pixels {
  const data = new Uint8Array(width * height * 4);
  const inverse = back(toCorners(place(frame)) ?? [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const front = hand?.(frame);
  const wall = wallOf({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [px, py] = [(x + 0.5) / width, (y + 0.5) / height];
      let color: readonly number[] = [0, 1, 2].map((part) => wall[(y * width + x) * 3 + part] ?? 0);
      if (inverse) {
        // Four looks at each pixel, so that no edge has steps.
        const sum = [0, 0, 0];
        for (const [dx, dy] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]] as const) {
          const [u, v] = moved(inverse, [px + dx / width, py + dy / height]);
          const one = u >= 0 && v >= 0 && u <= 1 && v <= 1 ? onSign(u, v) : color;
          for (let part = 0; part < 3; part++) sum[part] = (sum[part] ?? 0) + (one[part] ?? 0) / 4;
        }
        color = sum.map((one) => one * light(frame));
      }
      if (front && px >= front.x && py >= front.y && px < front.x + front.w && py < front.y + front.h) color = [196, 84 + 40 * chance(x >> 3, y >> 3, 9)[0], 70];
      const speck = (chance(x, y, frame + 1000)[0] - 0.5) * 6 * grain;
      const to = (y * width + x) * 4;
      for (let part = 0; part < 3; part++) data[to + part] = Math.min(255, Math.max(0, Math.round((color[part] ?? 0) + speck)));
      data[to + 3] = 255;
    }
  }
  return { width, height, data };
}

/** The film as small frames without the fourth number, as the one that follows wants them. */
export function signFilm(film: SignFilm): Uint8Array {
  const out = new Uint8Array(film.width * film.height * 3 * film.frames);
  for (let frame = 0, to = 0; frame < film.frames; frame++) {
    const { data } = signFrame(film, frame);
    for (let from = 0; from < data.length; from += 4, to += 3) out.set(data.subarray(from, from + 3), to);
  }
  return out;
}

/** The farthest corner of one from the same one of the other, in pixels. */
export const farthest = (one: readonly Point[], other: readonly Point[], { width, height }: Size): number =>
  Math.max(...one.map(([x, y], at) => Math.hypot((x - (other[at]?.[0] ?? 0)) * width, (y - (other[at]?.[1] ?? 0)) * height)));

/** Slides over the wall, leans back, and turns. */
export const drifting = (frame: number): Place => {
  const [dx, dy, lean, turn] = [frame * 0.006, Math.sin(frame / 6) * 0.02, frame * 0.0015, frame * 0.002];
  const corner = (x: number, y: number): Point => {
    const [cx, cy] = [(x - 0.35) * Math.cos(turn) - ((y - 0.45) * 9) / 16 * Math.sin(turn), ((x - 0.35) * Math.sin(turn) * 16) / 9 + (y - 0.45) * Math.cos(turn)];
    return [0.35 + cx + dx, 0.45 + cy + dy];
  };
  return [corner(0.2 + lean, 0.3 + lean), corner(0.5 - lean, 0.3), corner(0.5, 0.6), corner(0.2, 0.6 + lean / 2)];
};
