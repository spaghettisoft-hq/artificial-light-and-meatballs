import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { InferenceSession, Tensor } from "onnxruntime-node";
import * as z from "zod/mini";
import { type Line, type TtsAdapter, voiceFor } from "./adapter.ts";
import { Phonemizer } from "./phonemes.ts";
import type { Sound } from "./sound.ts";

/** What comes with every Piper voice, as `model.onnx.json`. */
const settings = z.object({
  audio: z.object({ sample_rate: z.number() }),
  espeak: z.object({ voice: z.string() }),
  inference: z.object({ noise_scale: z.number(), length_scale: z.number(), noise_w: z.number() }),
  num_speakers: z.number(),
  phoneme_id_map: z.record(z.string(), z.array(z.number())),
  speaker_id_map: z._default(z.record(z.string(), z.number()), {}),
});
export type PiperSettings = z.infer<typeof settings>;

/** Any voice made with Piper. Its own names for its speakers are in `speaker_id_map`, and one with a single speaker needs none. */
export class Piper implements TtsAdapter {
  private readonly voices: Readonly<Record<string, string>>;
  private readonly phonemizer: Phonemizer;
  private settings: PiperSettings | undefined;
  private session: InferenceSession | undefined;

  constructor(voices: Readonly<Record<string, string>>, phonemizer: string | undefined) {
    this.voices = voices;
    this.phonemizer = new Phonemizer(phonemizer);
  }

  async load(dir: string): Promise<void> {
    this.settings = settings.parse(JSON.parse(await readFile(join(dir, "model.onnx.json"), "utf8")));
    this.session = await InferenceSession.create(join(dir, "model.onnx"));
  }

  async speak({ text, voice, speed }: Line): Promise<Sound> {
    const { session, settings: own } = this;
    if (!session || !own) throw new Error("Piper isn't loaded.");
    const ids = piperIds(await this.phonemizer.withMarks(text, own.espeak.voice), own.phoneme_id_map);
    const { noise_scale, length_scale, noise_w } = own.inference;
    const speaker = own.speaker_id_map[voiceFor(this.voices, voice) ?? ""] ?? 0;
    const result = await session.run({
      input: new Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths: new Tensor("int64", [BigInt(ids.length)], [1]),
      scales: new Tensor("float32", [noise_scale, length_scale / speed, noise_w], [3]),
      ...(own.num_speakers > 1 && { sid: new Tensor("int64", [BigInt(speaker)], [1]) }),
    });
    const sound = result[session.outputNames[0] ?? ""];
    return { samples: Float32Array.from(sound?.data as Float32Array), rate: own.audio.sample_rate };
  }

  async close(): Promise<void> {
    await this.phonemizer.close();
    await this.session?.release();
    this.session = undefined;
  }
}

/** A number for each sound, with a pause between all of them, as Piper learned it. Newer voices have one for some pairs, such as "aɪ". */
export function piperIds(phonemes: string, map: PiperSettings["phoneme_id_map"]): number[] {
  const [start = [1], pause = [0], end = [2]] = [map["^"], map._, map.$];
  const sounds = [...phonemes.normalize("NFD")];
  const ids = [...start, ...pause];
  for (let at = 0; at < sounds.length; at++) {
    const [one = "", other = ""] = sounds.slice(at, at + 2);
    const pair = other && map[one + other];
    const found = pair || map[one];
    if (pair) at++;
    if (found) ids.push(...found, ...pause);
  }
  return [...ids, ...end];
}
