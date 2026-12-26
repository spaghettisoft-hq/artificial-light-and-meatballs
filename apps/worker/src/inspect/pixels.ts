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

/** Measures a picture on this machine. It throws when the file can't be opened. */
export async function measure(path: string, signal: AbortSignal): Promise<Measured> {
  const { picture } = await probe(path, { signal });
  if (!picture || picture.width < 1 || picture.height < 1) throw new Error("There is no picture in it.");
  const width = Math.min(WIDE, picture.width);
  const height = Math.max(1, Math.round((picture.height * width) / picture.width));
  const light = await ffmpeg(["-i", path, "-vf", `scale=${width}:${height}:flags=area,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], { signal });
  if (light.length < width * height) throw new Error("It broke off.");
  const isBlack = share(width * height, (at) => (light[at] ?? 0) > DARK) <= NOISE;
  return { width: picture.width, height: picture.height, isBlack, bars: isBlack ? [] : barsIn(light, width, height) };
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
