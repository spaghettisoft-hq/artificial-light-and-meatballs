import { probe } from "../../../../engines/media/probe.ts";
import { ffmpeg } from "../../../../engines/tool.ts";
import type { DataOf, PrevisSpec } from "../../../web/src/protocol/index.ts";
import { detail, log } from "../log.ts";
import { readLight, type Seen, type Side, sizeToRead } from "../inspect/pixels.ts";

/**
 * Something wrong with a take that can be measured here, for nothing, and comes out the same every time. `postfx` is for
 * what this computer can put right on a take that is good otherwise. `frames` is where it is, and without them it is all of it.
 */
export type Flaw = { what: string; fix: "postfx" | "regenerate"; frames?: [number, number] };

type Stretch = { from: number; to: number };
export type Subject = {
  /** The file as it came, and the small copy that the player and the film count frames in. */
  original: string;
  proxy: string;
  frames: number;
  fps: number;
  /** How long it has to be, in seconds. */
  seconds: number;
  /** Of the film. */
  filmFps: number;
  /** The shot in 3D that it follows, the part of that which is this shot, and what its camera does. */
  staging?: { video: string; part?: Stretch | undefined; spec: PrevisSpec } | undefined;
  signal: AbortSignal;
  /** How long each program may take for one thing. */
  timeoutMs?: number;
};

/** A program that hangs on an odd file may not hold up the film. */
const MEASURE_TIMEOUT_MS = 60_000;
/** The job's own signal, and a limit for one call. */
const within = ({ signal, timeoutMs = MEASURE_TIMEOUT_MS }: Pick<Subject, "signal" | "timeoutMs">): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);

/** A take may be this much shorter than its shot, in seconds. Models round, and the film holds a last frame that long without anybody seeing it. */
const SHORT = 0.3;
/** With fewer frames than this share of the film's, it stutters. */
const FEW = 0.8;
const SAMPLES = 8;
/** In how many of the frames something has to be until it is in all of the take. */
const MOST_OF = 0.75;

/** It only fails when the job itself is stopped. What can't be measured is no flaw. */
export async function measureTake(subject: Subject): Promise<Flaw[]> {
  const facts = await soundness(subject);
  // Nothing else can be said about a file that doesn't play.
  if (facts === "broken") return [{ what: "The file is broken, so it doesn't play to its end.", fix: "regenerate" }];
  const flaws: Flaw[] = [];
  const { seconds, filmFps } = subject;
  if (facts.seconds !== undefined && facts.seconds < seconds - SHORT) flaws.push({ what: `It is ${facts.seconds.toFixed(1)} seconds long, and the shot needs ${seconds.toFixed(1)}.`, fix: "regenerate" });
  if (facts.fps !== undefined && facts.fps < filmFps * FEW) flaws.push({ what: `It has ${Math.round(facts.fps)} frames a second and the film ${Math.round(filmFps)}, so it stutters.`, fix: "regenerate" });
  flaws.push(...framesIn((await orNothing(subject, () => sample(subject))) ?? [], subject.frames));
  const still = await orNothing(subject, () => standsStill(subject));
  if (still) flaws.push(still);
  return flaws;
}

async function orNothing<T>({ signal }: Subject, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    signal.throwIfAborted();
    log("something about a take can't be measured", { error: detail(error) });
    return undefined;
  }
}

/** Plays all of it. It is broken when it can't be played or has no picture. One that only took too long may be fine, so then nobody knows anything. */
async function soundness(subject: Subject): Promise<{ seconds?: number | undefined; fps?: number } | "broken"> {
  const { original: path } = subject;
  let limit = within(subject);
  try {
    const { picture, durationMs } = await probe(path, { signal: limit });
    if (!picture) return "broken";
    limit = within(subject);
    await ffmpeg(["-xerror", "-i", path, "-map", "0:v:0", "-f", "null", "-"], { signal: limit });
    return { seconds: durationMs === undefined ? undefined : durationMs / 1000, fps: picture.fps };
  } catch (error) {
    subject.signal.throwIfAborted();
    if (!limit.aborted) return "broken";
    log("a take took too long to play", { error: detail(error) });
    return {};
  }
}

type Sample = Seen & { frame: number };

/** Some frames of it, from the first to the last. */
async function sample(subject: Subject): Promise<Sample[]> {
  const { proxy, frames } = subject;
  const { picture } = await probe(proxy, { signal: within(subject) });
  if (!picture || picture.width < 1 || picture.height < 1) return [];
  const { width, height } = sizeToRead(picture);
  const wanted = evenly(0, Math.max(0, frames - 1), SAMPLES);
  const light = await grayFrames(proxy, wanted, { width, height }, within(subject));
  return light.map((one, index) => ({ frame: wanted[index] ?? 0, ...readLight(one, width, height) }));
}

function framesIn(all: readonly Sample[], frames: number): Flaw[] {
  if (all.length === 0) return [];
  if (all.every(({ isBlack }) => isBlack)) return [{ what: "It is black from start to end.", fix: "regenerate" }];
  /** From the first sample that has it up to the next one that doesn't. */
  const stretch = (has: (one: Sample) => boolean): [number, number] | undefined => {
    const [first, last] = [all.findIndex(has), all.findLastIndex(has)];
    return first < 0 ? undefined : [all[first]?.frame ?? 0, all[last + 1]?.frame ?? frames];
  };
  const flaws: Flaw[] = [];
  // A take can come up from black and go back to it. In between it has no business there.
  const inside = all.slice(all.findIndex(({ isBlack }) => !isBlack), all.findLastIndex(({ isBlack }) => !isBlack) + 1);
  const gap = inside.some(({ isBlack }) => isBlack) ? stretch((one) => one.isBlack && inside.includes(one)) : undefined;
  if (gap) flaws.push({ what: "It goes black in the middle.", fix: "regenerate", frames: gap });

  const seen = all.filter(({ isBlack }) => !isBlack);
  const isIn = (count: number): boolean => count >= seen.length * MOST_OF;
  const parts = (["across", "down"] as const).flatMap((way) => {
    const places = [...new Set(seen.flatMap(({ lines }) => lines[way].map((at) => at.toFixed(2))))];
    // The same line in all of them. A pole that the camera goes past moves.
    return places.filter((place) => isIn(seen.filter(({ lines }) => lines[way].some((at) => Math.abs(at - Number(place)) <= 0.015)).length));
  });
  if (parts.length > 0) flaws.push({ what: "Black lines split it into several pictures.", fix: "regenerate" });

  const sides = (["top", "bottom", "left", "right"] as const).filter((side) => seen.some(({ bars }) => bars.includes(side)));
  const throughout = sides.filter((side) => isIn(seen.filter(({ bars }) => bars.includes(side)).length));
  if (throughout.length > 0) flaws.push({ what: barsAre(throughout), fix: "postfx" });
  // For a moment only, and not in a single frame, which can be anything dark at the edge.
  else if (seen.filter(({ bars }) => bars.length > 0).length > 1) {
    const where = stretch(({ bars }) => bars.length > 0);
    flaws.push({ what: barsAre(sides), fix: "postfx", ...(where && { frames: where }) });
  }
  return flaws;
}

function barsAre(sides: readonly Side[]): string {
  const where = sides.map((side) => (side === "top" || side === "bottom" ? `the ${side}` : `the ${side} side`));
  return sides.length === 1 ? `There is a black bar at ${where[0]}.` : `There are black bars at ${where.slice(0, -1).join(", ")} and ${where.at(-1)}.`;
}

/** So small that noise and grain are gone, and a camera that moves still changes all of it. */
const SMALL = { width: 64, height: 36 };
const BLOCK = 4;
const MOMENTS = 12;
/** From 0 to 255, for the middle of a block. */
const CHANGED = 10;
/** The camera moves when at least this much of the picture changes, and stands still below the other. Somebody who only moves an arm is in between. */
const MOVES = 0.3;
const STANDS = 0.12;

/** Whether the camera should go somewhere and doesn't. The staging has to show that it does, and not only say so. */
async function standsStill(subject: Subject): Promise<Flaw | undefined> {
  const { proxy, frames, fps, staging } = subject;
  if (!staging || !hasCameraMove(staging.spec)) return undefined;
  const { frames: length, fps: rate } = staging.spec.shot;
  const { from, to } = staging.part ?? { from: 0, to: length / rate };
  const [planned, made] = await Promise.all([
    changing(staging.video, evenly(Math.round(from * rate), Math.max(0, Math.min(length, Math.round(to * rate)) - 1), MOMENTS), within(subject)),
    // What comes after the shot is over isn't in the film.
    changing(proxy, evenly(0, Math.max(0, Math.min(frames, Math.round((to - from) * fps)) - 1), MOMENTS), within(subject)),
  ]);
  // With a single frame of either nobody can say what moves.
  if (planned === undefined || made === undefined) return undefined;
  return planned >= MOVES && made < STANDS ? { what: "The camera moves in the 3D staging, and here it stands still.", fix: "regenerate" } : undefined;
}

const hasCameraMove = ({ shot: { camera = [], framing } }: PrevisSpec): boolean => (framing?.move !== undefined && framing.move !== "static") || camera.some((key) => JSON.stringify({ ...key, at: 0 }) !== JSON.stringify({ ...camera[0], at: 0 }));

/** How much of the picture is another one at some time than at another, from 0 to 1. It takes two frames to say so. */
async function changing(video: string, wanted: readonly number[], signal: AbortSignal): Promise<number | undefined> {
  const all = await grayFrames(video, wanted, SMALL, signal);
  if (all.length < 2) return undefined;
  const [across, down] = [SMALL.width / BLOCK, SMALL.height / BLOCK];
  let changed = 0;
  for (let block = 0; block < across * down; block++) {
    const means = all.map((light) => {
      let sum = 0;
      for (let at = 0; at < BLOCK * BLOCK; at++) sum += light[(Math.floor(block / across) * BLOCK + Math.floor(at / BLOCK)) * SMALL.width + (block % across) * BLOCK + (at % BLOCK)] ?? 0;
      return sum / (BLOCK * BLOCK);
    });
    if (Math.max(...means) - Math.min(...means) > CHANGED) changed++;
  }
  return changed / (across * down);
}

/** So many frames from the first to the last. One that would begin after its end is only its end. */
function evenly(first: number, last: number, count: number): number[] {
  const from = Math.max(0, Math.min(first, last));
  return [...new Set(Array.from({ length: count }, (_, index) => Math.round(from + (index * (last - from)) / Math.max(1, count - 1))))];
}

/** How light each pixel of these frames is. A clip that is shorter than it says has fewer. */
async function grayFrames(video: string, frames: readonly number[], { width, height }: { width: number; height: number }, signal: AbortSignal): Promise<Uint8Array[]> {
  const these = frames.map((frame) => `eq(n\\,${frame})`).join("+");
  const bytes = await ffmpeg(["-i", video, "-vf", `select=${these},scale=${width}:${height}:flags=area,format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", "-"], { signal });
  const size = width * height;
  return Array.from({ length: Math.floor(bytes.length / size) }, (_, index) => bytes.subarray(index * size, (index + 1) * size));
}

/** A machine mishears names and small words. Below this it heard another line. */
const HEARD = 0.5;

/**
 * Whether what a machine heard in a take is what it was asked to say. Very short lines are only checked for being there at
 * all, because one word that was misheard is all of them.
 */
export function heardFlaw(lines: readonly string[], heard: string): Flaw | undefined {
  const wanted = wordsIn(lines.join(" "));
  if (wanted.length === 0) return undefined;
  const line = lines.join(" ").trim();
  const said = wordsIn(heard);
  if (said.length === 0) return { what: `Nobody says “${line}”`, fix: "regenerate" };
  return wanted.length > 2 && inOrder(wanted, said) / wanted.length < HEARD ? { what: `It says “${heard.trim()}”, and the line is “${line}”`, fix: "regenerate" } : undefined;
}

const wordsIn = (text: string): string[] => text.toLowerCase().normalize("NFKD").replace(/[\p{M}'’]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];

/** How many words of one are in the other, in the same order. */
function inOrder(one: readonly string[], other: readonly string[]): number {
  let row = new Array<number>(other.length + 1).fill(0);
  for (const word of one) {
    const next = [0];
    other.forEach((each, index) => next.push(each === word ? (row[index] ?? 0) + 1 : Math.max(row[index + 1] ?? 0, next[index] ?? 0)));
    row = next;
  }
  return row.at(-1) ?? 0;
}

/** What a take was asked to say, and whether it could. A voice that was recorded plays over it, and then it has none of its own. */
export function linesAsked({ lines, params }: DataOf<"take">["recipe"], hasRecording: boolean): string[] {
  const isMute = params.generate_audio === false || params.sound === false || params.sound === "off";
  return isMute || hasRecording ? [] : (lines ?? []).map(({ text }) => text).filter((text) => text.trim());
}
