import { SAMPLE_RATE } from "../cut/mix.ts";
import { ffmpeg, type RunOptions } from "../tool.ts";
import { type Beats, findBeats, isGentle } from "./beat-sync.ts";
import { readAll } from "./level.ts";

/** The beats of any file with sound in it. */
export async function beatsIn(file: string, options?: RunOptions): Promise<Beats> {
  const sound = await readAll(file, options);
  const samples = new Float32Array(sound.length / 2);
  for (let at = 0; at < samples.length; at++) samples[at] = ((sound[at * 2] ?? 0) + (sound[at * 2 + 1] ?? 0)) / 2;
  return findBeats({ samples, rate: SAMPLE_RATE });
}

/** The same music a little faster or slower, at the same pitch. Anything but a gentle change is refused, because that is heard. */
export async function changeTempo(from: string, to: string, tempo: number, options?: RunOptions): Promise<void> {
  if (!isGentle(tempo)) throw new RangeError("ALM plays music up to 4% faster or slower. More than that is heard.");
  await ffmpeg(["-i", from, "-map", "0:a:0", "-af", `aresample=${SAMPLE_RATE},atempo=${tempo.toFixed(6)}`, "-c:a", "pcm_s16le", "-map_metadata", "-1", to], options);
}
