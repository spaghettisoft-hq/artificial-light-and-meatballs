import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { type Line, TooLong, type TtsAdapter, voiceFor } from "./adapter.ts";
import { kokoroPhonemes } from "./kokoro-words.ts";
import { Phonemizer } from "./phonemes.ts";
import type { Sound } from "./sound.ts";

const RATE = 24_000;
/** The most sounds Kokoro holds, with the marks at both ends. */
const MOST_TOKENS = 512;
const STYLE_SIZE = 256;

/** Kokoro, straight on ONNX Runtime. */
export class Kokoro implements TtsAdapter {
  private readonly voices: Readonly<Record<string, string>>;
  private readonly phonemizer: Phonemizer;
  /** A voice's file holds one style for each number of sounds. */
  private readonly styles = new Map<string, Float32Array>();
  private vocabulary: Readonly<Record<string, number>> = {};
  private session: InferenceSession | undefined;
  private dir = "";
  /** The files this model has for its voices. */
  private files: ReadonlySet<string> = new Set();

  constructor(voices: Readonly<Record<string, string>>, phonemizer: string | undefined) {
    this.voices = voices;
    this.phonemizer = new Phonemizer(phonemizer);
  }

  async load(dir: string): Promise<void> {
    this.dir = dir;
    this.files = new Set(await readdir(join(dir, "voices")));
    const tokenizer = JSON.parse(await readFile(join(dir, "tokenizer.json"), "utf8")) as { model: { vocab: Record<string, number> } };
    this.vocabulary = tokenizer.model.vocab;
    this.session = await InferenceSession.create(join(dir, "onnx/model.onnx"));
  }

  async speak({ text, voice, speed }: Line): Promise<Sound> {
    if (!this.session) throw new Error("Kokoro isn't loaded.");
    const own = kokoroVoice(this.voices, this.files, voice);
    const tokens = kokoroTokens(await kokoroPhonemes(text, own, this.phonemizer), this.vocabulary);
    const { waveform } = await this.session.run({
      input_ids: new Tensor("int64", BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
      style: new Tensor("float32", await this.style(own, tokens.length - 2), [1, STYLE_SIZE]),
      speed: new Tensor("float32", [speed], [1]),
    });
    return { samples: Float32Array.from(waveform?.data as Float32Array), rate: RATE };
  }

  async close(): Promise<void> {
    await this.phonemizer.close();
    await this.session?.release();
    this.session = undefined;
  }

  private async style(voice: string, sounds: number): Promise<Float32Array> {
    let styles = this.styles.get(voice);
    if (!styles) {
      const file = await readFile(join(this.dir, "voices", `${voice}.bin`));
      styles = new Float32Array(Uint8Array.from(file).buffer);
      this.styles.set(voice, styles);
    }
    const at = Math.min(Math.max(sounds, 0), styles.length / STYLE_SIZE - 1) * STYLE_SIZE;
    return styles.slice(at, at + STYLE_SIZE);
  }
}

/** The model's voice for one of ALM's. It is always one that has a file, so what a line asks for never becomes a path. */
export function kokoroVoice(voices: Readonly<Record<string, string>>, files: ReadonlySet<string>, id: string): string {
  const own = [voiceFor(voices, id), id, "af_heart"].find((one) => one !== undefined && files.has(`${one}.bin`));
  if (own === undefined) throw new Error("This Kokoro model has none of its voices.");
  return own;
}

/** A number for each sound Kokoro knows, between two marks. Left alone it would drop all past its limit and say nothing. */
export function kokoroTokens(phonemes: string, vocabulary: Readonly<Record<string, number>>): number[] {
  const mark = vocabulary.$ ?? 0;
  const tokens = [mark, ...[...phonemes].flatMap((sound) => vocabulary[sound] ?? []), mark];
  if (tokens.length > MOST_TOKENS) throw new TooLong();
  return tokens;
}
