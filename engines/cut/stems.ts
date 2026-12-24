import { join } from "node:path";
import type { Film } from "../../apps/web/src/film/index.ts";
import { ffmpeg, type RunOptions } from "../tool.ts";
import { bytesOf, loudnessGain } from "./loudness.ts";
import { audibleClips, mixFilm, SAMPLE_RATE, type Stem, STEMS } from "./mix.ts";

/** Room left above the loudest sample of any stem. */
const HEADROOM = 10 ** (-1 / 20);

/**
 * The mix in parts, for somebody else to mix again. Every part is as long as the film and changed by
 * the same amount, so together they are the mix before its final limiter. Silent parts are left out.
 */
export async function renderStems(
  film: Film,
  targetLufs: number,
  folder: string,
  fileOf: (assetId: string) => Promise<string>,
  options: RunOptions = {},
): Promise<{ stem: Stem; path: string }[]> {
  const clips = audibleClips(film);
  const parts: { stem: Stem; sound: Float32Array }[] = [];
  for (const stem of STEMS) {
    const own = clips.filter((clip) => clip.stem === stem);
    if (own.length > 0) parts.push({ stem, sound: await mixFilm(film, own, fileOf, options) });
  }
  const [first] = parts;
  if (!first) return [];
  const whole = first.sound.map((_, index) => parts.reduce((sum, { sound }) => sum + (sound[index] ?? 0), 0));
  const loudest = parts.reduce((most, { sound }) => sound.reduce((peak, value) => Math.max(peak, Math.abs(value)), most), 0);
  const gain = Math.min(await loudnessGain(whole, targetLufs, options), HEADROOM / Math.max(loudest, 1e-6));
  return Promise.all(
    parts.map(async ({ stem, sound }) => {
      const path = join(folder, `${stem}.flac`);
      const raw = ["-f", "f32le", "-ar", String(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0"];
      const feed = (write: (chunk: Uint8Array) => Promise<void>): Promise<void> => write(bytesOf(sound.map((value) => value * gain)));
      await ffmpeg([...raw, "-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", path], { ...options, feed });
      return { stem, path };
    }),
  );
}
