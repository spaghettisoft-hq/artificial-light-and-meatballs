import { probe } from "../../../../engines/media/probe.ts";
import { ffmpeg } from "../../../../engines/tool.ts";

const SIDES = ["top", "bottom", "left", "right"] as const;
export type Side = (typeof SIDES)[number];
/** What there is to say about a picture without knowing what it shows. */
export type Measured = { width: number; height: number; /** Sides with a black bar along all of them. */ bars: Side[]; isBlack: boolean };

/** Wide enough to find a bar of a few pixels, and quick to go through. */
const WIDE = 960;
/** From 0 to 255. A picture that was saved with losses has no pure black. */
const DARK = 24;
/** How many bright pixels a dark row may have, for the noise of the same losses. */
const NOISE = 0.005;
/** Of the width or the height. Less is the edge of the picture itself. */
const THINNEST = 0.01;
/** A bar ends all at once. This is how much of its length has light right behind it, alone and with one like it across. */
const LIT = { alone: 0.5, paired: 0.2 };
/** Two bars that belong together are about as wide. */
const ALIKE = 1.6;

/** How large a picture is to go through. */
export function sizeToRead(picture: { width: number; height: number }): { width: number; height: number } {
  const width = Math.min(WIDE, picture.width);
  return { width, height: Math.max(1, Math.round((picture.height * width) / picture.width)) };
}

/** What there is to say about one picture, from how light each of its pixels is. `lines` are thin black ones that cut all of it into parts. */
export type Seen = Pick<Measured, "bars" | "isBlack"> & { lines: { across: number[]; down: number[] } };
export function readLight(light: Uint8Array, width: number, height: number): Seen {
  const isBlack = share(width * height, (at) => (light[at] ?? 0) > DARK) <= NOISE;
  const bars = isBlack ? [] : barsIn(light, width, height);
  return { isBlack, bars, lines: isBlack ? { across: [], down: [] } : { across: linesIn(light, width, height, true), down: linesIn(light, width, height, false) } };
}

/** Measures a picture on this machine. It throws when the file can't be opened. */
export async function measure(path: string, signal: AbortSignal): Promise<Measured> {
  const { picture } = await probe(path, { signal });
  if (!picture || picture.width < 1 || picture.height < 1) throw new Error("There is no picture in it.");
  const { width, height } = sizeToRead(picture);
  const light = await ffmpeg(["-i", path, "-vf", `scale=${width}:${height}:flags=area,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], { signal });
  if (light.length < width * height) throw new Error("It broke off.");
  const { isBlack, bars } = readLight(light, width, height);
  return { width: picture.width, height: picture.height, isBlack, bars };
}

/** Of the width or the height. A wider one is a wall or a door, and one that touches the edge is a bar. */
const THICKEST = 0.04;
/** How much of what is right beside a line has light in it. */
const BESIDE = 0.6;

/** Where thin black lines go from one edge to the other, as fractions of the picture. Several frames in one look like that. */
function linesIn(light: Uint8Array, width: number, height: number, isAcross: boolean): number[] {
  const [deep, long] = isAcross ? [height, width] : [width, height];
  const lit = (at: number): number => share(long, (place) => (light[isAcross ? at * width + place : place * width + at] ?? 0) > DARK);
  const found: number[] = [];
  for (let at = 1; at < deep - 1; at++) {
    if (lit(at) > NOISE) continue;
    const from = at;
    while (at < deep && lit(at) <= NOISE) at++;
    const isThin = at - from >= 2 && (at - from) / deep <= THICKEST;
    if (isThin && from > 2 && at < deep - 2 && lit(from - 2) >= BESIDE && lit(at + 1) >= BESIDE) found.push((from + at) / 2 / deep);
  }
  return found;
}

const share = (count: number, is: (at: number) => boolean): number => {
  let found = 0;
  for (let at = 0; at < count; at++) if (is(at)) found++;
  return found / Math.max(1, count);
};

function barsIn(light: Uint8Array, width: number, height: number): Side[] {
  const edge = (side: Side): { depth: number; lit: number } => {
    const isFlat = side === "top" || side === "bottom";
    const [across, along] = isFlat ? [height, width] : [width, height];
    /** How light it is `deep` pixels into the picture from this side. */
    const at = (deep: number, place: number): number => {
      const row = side === "top" ? deep : side === "bottom" ? height - 1 - deep : place;
      const column = side === "left" ? deep : side === "right" ? width - 1 - deep : place;
      return light[row * width + column] ?? 0;
    };
    let deep = 0;
    while (deep < across / 2 && share(along, (place) => at(deep, place) > DARK) <= NOISE) deep++;
    // The row in between can be a mix of both.
    const behind = Math.min(across - 1, deep + 2);
    return { depth: deep / across, lit: share(along, (place) => at(behind, place) > DARK) };
  };
  const all = { top: edge("top"), bottom: edge("bottom"), left: edge("left"), right: edge("right") };
  const other = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;
  return SIDES.filter((side) => {
    const [one, across] = [all[side], all[other[side]]];
    if (one.depth < THINNEST) return false;
    const isPaired = across.depth >= THINNEST && Math.max(one.depth, across.depth) <= ALIKE * Math.min(one.depth, across.depth);
    return one.lit >= (isPaired ? LIT.paired : LIT.alone);
  });
}
