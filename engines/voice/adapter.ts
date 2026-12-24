import type { SttAdapterName, TtsAdapterName } from "../tools/catalog.ts";
import type { Sound } from "./sound.ts";

/** `voice` is ALM's own id, such as `af_heart`. Each adapter knows which of its model's voices that is. */
export type Line = { text: string; voice: string; speed: number };

/** A model that speaks. */
export interface TtsAdapter {
  /** Gets ready to speak, with the model in this folder. */
  load(dir: string): Promise<void>;
  /** Throws `TooLong` when the line has more sounds than the model holds. */
  speak(line: Line): Promise<Sound>;
  close(): Promise<void>;
}

/** A model that listens. */
export interface SttAdapter {
  load(dir: string): Promise<void>;
  /** The words in a phrase, or nothing when nobody speaks. One channel, 16 bits a sample, 16,000 samples a second. */
  hear(pcm16k: Uint8Array): Promise<string>;
  close(): Promise<void>;
}

/** The line has to be said in parts. */
export class TooLong extends Error {
  override name = "TooLong";
}

/** All that a model's own process has to know. */
export type Plan<Name extends TtsAdapterName | SttAdapterName = TtsAdapterName | SttAdapterName> = {
  adapter: Name;
  folder: string;
  /** Where the phonemizer is, for a model that needs one. */
  phonemizer?: string;
  /** ALM's voices, each with the model's own name for it. */
  voices: Readonly<Record<string, string>>;
};

/** Only the adapter that is used gets loaded, so a broken library never stops another one. */
export async function ttsAdapter({ adapter, phonemizer, voices }: Plan<TtsAdapterName>): Promise<TtsAdapter> {
  switch (adapter) {
    case "kokoro":
      return new (await import("./kokoro.ts")).Kokoro(voices, phonemizer);
    case "piper-onnx":
      return new (await import("./piper.ts")).Piper(voices, phonemizer);
    case "os-voice":
      return new (await import("./os-voice.ts")).OsVoice();
  }
}

export async function sttAdapter({ adapter }: Plan<SttAdapterName>): Promise<SttAdapter> {
  switch (adapter) {
    case "parakeet":
      return new (await import("./parakeet.ts")).Parakeet();
    case "whisper":
      return new (await import("./whisper.ts")).Whisper();
  }
}

/** The model's name for a voice. One it doesn't have gets another of the same gender, which is the id's second letter. */
export function voiceFor(voices: Readonly<Record<string, string>>, id: string): string | undefined {
  return voices[id] ?? Object.entries(voices).find(([one]) => one[1] === id[1])?.[1] ?? Object.values(voices)[0];
}
