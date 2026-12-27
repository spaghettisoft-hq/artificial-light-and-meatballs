import { bytesOf, measureLoudness, PEAK_LIMIT_DB, setLoudness } from "../cut/loudness.ts";
import { SAMPLE_RATE } from "../cut/mix.ts";
import { readStereo } from "../media/sound.ts";
import { ffmpeg, type RunOptions } from "../tool.ts";
import { LINE_LUFS } from "../voice/sound.ts";

/** How far a single peak may be held down to get there. A door that slams is mostly one peak, and would lose the slam. */
const MOST_HELD_DB = 3;

/** Writes a sound as a WAV of two channels at `LINE_LUFS`, with one gain over all of it. One whose peaks are in the way stays quieter. */
export async function levelFile(from: string, to: string, options: RunOptions = {}): Promise<{ path: string; durationMs: number }> {
  const sound = await readAll(from, options);
  if (sound.length === 0) throw new Error("There is no sound in what the model made.");
  const { lufs, peakDb } = await measureLoudness(sound, options);
  const level = await setLoudness(sound, Math.min(LINE_LUFS, lufs + PEAK_LIMIT_DB - peakDb + MOST_HELD_DB), options);
  await ffmpeg(["-f", "f32le", "-ar", String(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0", "-c:a", "pcm_s16le", "-map_metadata", "-1", to], { ...options, feed: (write) => write(bytesOf(level)) });
  return { path: to, durationMs: Math.round((level.length / 2 / SAMPLE_RATE) * 1000) };
}

/** All of a file's sound, in two channels beside each other at the rate of the mix. */
export async function readAll(file: string, options?: RunOptions): Promise<Float32Array> {
  const parts: Float32Array[] = [];
  await readStereo(file, SAMPLE_RATE, (samples) => void parts.push(samples), options);
  const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
