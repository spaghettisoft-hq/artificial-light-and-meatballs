import { DUCK_ATTACK_FRAMES, DUCK_RELEASE_FRAMES, type Film, type Media } from "../../film";
import { type Pass, passEnd, timeAt } from "../transport";

/** One stretch of one recording, placed on the clock. */
export type Voice = {
  key: string;
  url: string;
  channel: string;
  /** Clock time it starts and stops. */
  when: number;
  until: number;
  /** Seconds into the recording at `when`. */
  offset: number;
  rate: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  /** Seconds of the clip that were already over at `when`. */
  elapsed: number;
};

/** Faster than this, speech is noise. */
const FASTEST_AUDIBLE = 2;

export const scoreChannel = (scoreId: string): string => `score:${scoreId}`;
export const dbToGain = (db: number): number => 10 ** (db / 20);

type Placed = {
  id: string;
  channel: string;
  assetId: string;
  at: number;
  frames: number;
  in: number;
  gainDb: number;
  fadeIn: number;
  fadeOut: number;
};

/** Every score plays all the time, and only one is turned up. That is why switching is instant. */
export function placedSounds(film: Film): Placed[] {
  const flat = { at: 0, in: 0, gainDb: 0, fadeIn: 0, fadeOut: 0 };
  return [
    ...joined(film.sounds.map(({ trackId, ...sound }) => ({ ...sound, channel: trackId }))),
    ...film.scores.map(({ id, assetId }) => ({
      id: scoreChannel(id),
      channel: scoreChannel(id),
      assetId,
      frames: film.frames,
      ...flat,
    })),
  ];
}

/** Sections cut from one recording with nothing removed play as one, with no seam. */
function joined(sounds: readonly Placed[]): Placed[] {
  const result: Placed[] = [];
  for (const sound of sounds) {
    // Several sounds share a channel, such as every track of an imported film. The one this
    // carries on from is rarely the last one placed.
    const before = result.findLast((other) => carriesOn(other, sound));
    if (before) {
      before.frames += sound.frames;
      before.fadeOut = sound.fadeOut;
    } else {
      result.push({ ...sound });
    }
  }
  return result;
}

/** True when the second picks up the same recording exactly where the first leaves it. */
function carriesOn(first: Placed, second: Placed): boolean {
  return (
    first.channel === second.channel &&
    first.assetId === second.assetId &&
    first.at + first.frames === second.at &&
    first.in + first.frames === second.in &&
    first.gainDb === second.gainDb &&
    first.fadeOut === 0 &&
    second.fadeIn === 0
  );
}

/** What should be sounding or about to sound between two clock times. */
export function planVoices(
  sounds: readonly Placed[],
  passes: readonly Pass[],
  now: number,
  horizon: number,
  urlOf: (assetId: string) => string | undefined,
): Voice[] {
  const voices: Voice[] = [];
  for (const pass of passes) {
    if (pass.rate <= 0 || pass.rate > FASTEST_AUDIBLE) continue;
    for (const sound of sounds) {
      const from = Math.max(sound.at, pass.from);
      const to = Math.min(sound.at + sound.frames, pass.to);
      if (to <= from) continue;
      const when = timeAt(pass, from);
      const until = timeAt(pass, to);
      if (until <= now || when > horizon) continue;
      const url = urlOf(sound.assetId);
      if (!url) continue;
      const seconds = (frames: number): number => frames / (pass.fps * pass.rate);
      voices.push({
        key: `${sound.id}#${pass.id}`,
        url,
        channel: sound.channel,
        when,
        until,
        offset: (sound.in + from - sound.at) / pass.fps,
        rate: pass.rate,
        gain: dbToGain(sound.gainDb),
        fadeIn: seconds(sound.fadeIn),
        fadeOut: to < sound.at + sound.frames ? 0 : seconds(sound.fadeOut),
        elapsed: seconds(from - sound.at),
      });
    }
  }
  return voices;
}

/** A stop is dead, but not a click. */
const STOP_FRAMES = 1;

/** How loud the music is at a frame, from 0 to 1. */
export function duckLevel(film: Pick<Film, "ducks" | "duckDb" | "stops">, frame: number): number {
  let level = duckedLevel(film, frame);
  for (const { at, frames } of film.stops ?? []) {
    const down = (frame - at + STOP_FRAMES) / STOP_FRAMES;
    const up = (at + frames - frame) / STOP_FRAMES;
    level *= 1 - Math.min(1, Math.max(0, Math.min(down, up)));
  }
  return level;
}

function duckedLevel(film: Pick<Film, "ducks" | "duckDb">, frame: number): number {
  if (film.duckDb >= 0) return 1;
  const low = dbToGain(film.duckDb);
  let depth = 0;
  for (const { at, frames } of film.ducks) {
    if (frame >= at + frames + DUCK_RELEASE_FRAMES) continue;
    if (frame <= at - DUCK_ATTACK_FRAMES) break;
    const down = (frame - (at - DUCK_ATTACK_FRAMES)) / DUCK_ATTACK_FRAMES;
    const up = (at + frames + DUCK_RELEASE_FRAMES - frame) / DUCK_RELEASE_FRAMES;
    depth = Math.max(depth, Math.min(1, down, up));
  }
  return 1 - (1 - low) * depth;
}

/** The same curve as corner points on the clock, one per frame along each ramp. */
export function duckPoints(film: Film, pass: Pass): Array<{ time: number; level: number }> {
  if (pass.rate <= 0) return [];
  const frames = new Set<number>();
  for (const { at, frames: length } of film.stops ?? []) {
    for (const edge of [at - STOP_FRAMES, at, at + length - STOP_FRAMES, at + length]) frames.add(edge);
  }
  for (const { at, frames: length } of film.duckDb < 0 ? film.ducks : []) {
    for (let step = 0; step <= DUCK_ATTACK_FRAMES; step++) frames.add(at - step);
    for (let step = 0; step <= DUCK_RELEASE_FRAMES; step++) frames.add(at + length + step);
  }
  return [...frames]
    .filter((frame) => frame > pass.from && frame <= pass.to)
    .sort((a, b) => a - b)
    .map((frame) => ({ time: timeAt(pass, frame), level: duckLevel(film, frame) }));
}

/** Loops need the next lap planned before this one ends. */
export function endsSoon(pass: Pass, now: number, within: number): boolean {
  return passEnd(pass) - now < within;
}

export type ResolveUrl = (media: Media, assetId: string, use: "picture" | "sound" | "poster" | "peaks") => string;
