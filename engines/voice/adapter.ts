import { type Adapter, loadAdapter } from "../audio/adapters.ts";
import { checkConsent } from "../audio/consent.ts";
import type { ControlValues } from "../audio/manifest.ts";
import type { Pack } from "../audio/packs.ts";
import type { Sound } from "./sound.ts";

/**
 * A line, and how to say it. `voice` is ALM's own id, such as `af_heart`, or one of the model's. Each adapter knows which of its model's
 * voices that is. The rest is for models that take direction, and any other one leaves it out.
 */
export type Line = {
  text: string;
  voice: string;
  speed: number;
  emotion?: string;
  /** In plain words, such as "whispering, out of breath". */
  stylePrompt?: string;
  /** The path of a recording whose voice it copies. Without `consentVerified: true` nobody does. */
  referenceAudio?: string;
  consentVerified?: boolean;
  /** The same number says it the same way again. */
  seed?: number;
  /** How long it should take, in seconds. */
  durationTarget?: number;
  /** What is heard with it, such as `laugh`. */
  tags?: readonly string[];
  /** What else this very model can be told, by the names in its catalog entry. */
  controls?: ControlValues;
};
/** What came of a line. `seed` is there when the model says which one it used. */
export type Spoken = Sound & { seed?: number };

/** A model that speaks. */
export interface TtsAdapter {
  /** Gets ready to speak, with the model in this folder. */
  load(dir: string): Promise<void>;
  /** Says something, or nothing, so that the first real line isn't slower than the rest. Without it a word is said in the model's first voice. */
  warm?(): Promise<void>;
  /** Throws `TooLong` when the line has more sounds than the model holds. */
  speak(line: Line): Promise<Spoken>;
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
export type Plan = {
  adapter: string;
  folder: string;
  /** Where the phonemizer is, for a model that needs one. */
  phonemizer?: string;
  /** For an adapter that runs a program of its own. */
  pack?: Pack;
  /** The ids of its voices, each with the model's own name for it. */
  voices: Readonly<Record<string, string>>;
};

/** The model that speaks by this plan. Whatever it is, it copies nobody's voice without a yes. `find` says where adapters are, for a test. */
export async function ttsAdapter(plan: Plan, find?: (name: string) => URL): Promise<TtsAdapter> {
  const voice = await voiceBy(await loadAdapter(plan.adapter, find), plan);
  return {
    load: (dir) => voice.load(dir),
    async warm() {
      if (voice.warm) await voice.warm();
      else await voice.speak({ text: "Ready.", voice: Object.keys(plan.voices)[0] ?? "", speed: 1 });
    },
    async speak(line) {
      checkConsent(line);
      return voice.speak(line);
    },
    close: () => voice.close(),
  };
}

async function voiceBy(adapter: Adapter, plan: Plan): Promise<TtsAdapter> {
  if ("voice" in adapter) return adapter.voice(plan);
  if (!adapter.does.includes("tts")) throw new Error(`${plan.adapter} doesn't speak.`);
  return new (await import("../audio/program-voice.ts")).ProgramVoice(adapter, plan);
}

/** Only the adapter that is used gets loaded, so a broken library never stops another one. */
export async function sttAdapter({ adapter }: Plan): Promise<SttAdapter> {
  switch (adapter) {
    case "parakeet":
      return new (await import("./parakeet.ts")).Parakeet();
    case "whisper":
      return new (await import("./whisper.ts")).Whisper();
    default:
      throw new Error(`ALM has nothing that listens called ${adapter}.`);
  }
}

/** The model's name for a voice. One it doesn't have gets another of the same gender, which is the id's second letter. */
export function voiceFor(voices: Readonly<Record<string, string>>, id: string): string | undefined {
  return voices[id] ?? Object.entries(voices).find(([one]) => one[1] === id[1])?.[1] ?? Object.values(voices)[0];
}
