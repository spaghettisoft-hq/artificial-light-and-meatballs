import { type Film, SCORE_TRACK } from "../../apps/web/src/film/index.ts";
import { dbToGain, duckLevel, placedSounds, scoreChannel } from "../../apps/web/src/player/audio/plan.ts";
import { rateText } from "../media/rate.ts";
import { readStereo } from "../media/sound.ts";
import type { RunOptions } from "../tool.ts";

export const SAMPLE_RATE = 48_000;
/** The player hides the edge where a sound is cut off with the same short ramp. */
const EDGE_SAMPLES = Math.round(0.004 * SAMPLE_RATE);

/** The parts a mix is handed over in. */
export const STEMS = ["dialogue", "effects", "music"] as const;
export type Stem = (typeof STEMS)[number];

/** One sound, placed in samples, with everything that decides how loud it is. */
export type PlacedClip = {
  assetId: string;
  at: number;
  in: number;
  samples: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  /** The music steps back under speech. */
  ducked: boolean;
  stem: Stem;
};

/** The place of a frame edge in samples. Counted from zero each time, so rounding never adds up. */
export function sampleAt(frame: number, fps: number): number {
  const [top = 24, bottom = 1] = rateText(fps).split("/").map(Number);
  return Math.round((frame * SAMPLE_RATE * bottom) / top);
}

/** What can be heard: the film's sounds and its one chosen score, at the mixer's levels. */
export function audibleClips(film: Film): PlacedClip[] {
  const channels = channelLevels(film);
  return placedSounds(film).flatMap((sound) => {
    const channel = channels.get(sound.channel);
    if (!channel || channel.gain === 0 || sound.frames <= 0) return [];
    const at = sampleAt(sound.at, film.fps);
    return [
      {
        assetId: sound.assetId,
        at,
        in: sampleAt(sound.in, film.fps),
        samples: sampleAt(sound.at + sound.frames, film.fps) - at,
        gain: dbToGain(sound.gainDb) * channel.gain,
        fadeIn: sampleAt(sound.fadeIn, film.fps),
        fadeOut: sampleAt(sound.fadeOut, film.fps),
        ducked: channel.ducked,
        stem: channel.stem,
      },
    ];
  });
}

type Channel = { gain: number; ducked: boolean; stem: Stem };

/** The same rules as the player's mixer: mute wins, and one solo silences everything else. */
function channelLevels(film: Film): Map<string, Channel> {
  const soloed = film.tracks.some((track) => track.solo);
  const levels = new Map<string, Channel>();
  for (const { id, role, gainDb, muted, solo } of film.tracks) {
    const stem = role === "voice" ? "dialogue" : role;
    levels.set(id, { gain: muted || (soloed && !solo) ? 0 : dbToGain(gainDb), ducked: role === "music", stem });
  }
  const score = film.tracks.find((track) => track.id === SCORE_TRACK);
  for (const { id } of film.scores) {
    const heard = id === film.activeScoreId && !score?.muted && (!soloed || score?.solo === true);
    levels.set(scoreChannel(id), { gain: heard ? dbToGain(score?.gainDb ?? 0) : 0, ducked: true, stem: "music" });
  }
  return levels;
}

/** The stretch of a file between two samples. It reads from the start, because a jump into AAC is not exact. */
async function decode(file: string, from: number, to: number, options: RunOptions): Promise<Float32Array> {
  const kept = new Float32Array((to - from) * 2);
  let at = -from * 2;
  await readStereo(file, SAMPLE_RATE, (samples) => {
    const wanted = samples.subarray(Math.max(0, -at), Math.max(0, kept.length - at));
    if (wanted.length > 0) kept.set(wanted, Math.max(0, at));
    at += samples.length;
  }, options);
  return kept;
}

/** Adds everything up. The result is two interleaved channels, exactly as long as the film. */
export async function mixFilm(
  film: Film,
  clips: readonly PlacedClip[],
  fileOf: (assetId: string) => Promise<string>,
  options: RunOptions = {},
): Promise<Float32Array> {
  const out = new Float32Array(sampleAt(film.frames, film.fps) * 2);
  const duck = duckCurve(film);
  for (const [assetId, uses] of Map.groupBy(clips, (clip) => clip.assetId)) {
    const from = Math.min(...uses.map((clip) => clip.in));
    const to = Math.max(...uses.map((clip) => clip.in + clip.samples));
    const sound = await decode(await fileOf(assetId), from, to, options);
    for (const clip of uses) add(out, sound, clip, clip.in - from, clip.ducked ? duck : undefined);
  }
  return out;
}

function add(out: Float32Array, sound: Float32Array, clip: PlacedClip, offset: number, duck?: (sample: number) => number): void {
  const { at, samples, gain, fadeIn, fadeOut } = clip;
  const edge = samples > EDGE_SAMPLES * 4 ? EDGE_SAMPLES : 0;
  const last = Math.min(samples, out.length / 2 - at, sound.length / 2 - offset);
  for (let index = 0; index < last; index++) {
    const left = samples - index;
    let level = gain;
    if (index < fadeIn) level *= index / fadeIn;
    if (left < fadeOut) level *= left / fadeOut;
    if (left < edge) level *= left / edge;
    if (duck) level *= duck(at + index);
    const to = (at + index) * 2;
    const source = (offset + index) * 2;
    out[to] = (out[to] ?? 0) + (sound[source] ?? 0) * level;
    out[to + 1] = (out[to + 1] ?? 0) + (sound[source + 1] ?? 0) * level;
  }
}

/** The player's own duck curve: a level at each frame and a straight line in between. */
function duckCurve(film: Film): (sample: number) => number {
  const levels = Float32Array.from({ length: film.frames + 2 }, (_, frame) => duckLevel(film, frame));
  const perFrame = sampleAt(1000, film.fps) / 1000;
  return (sample) => {
    const place = sample / perFrame;
    const frame = Math.min(film.frames, Math.floor(place));
    const here = levels[frame] ?? 1;
    return here + ((levels[frame + 1] ?? here) - here) * (place - frame);
  };
}
