import type { DataOf } from "../protocol";

type Voice = NonNullable<DataOf<"character">["voice"]>;

export type VoiceChoice = Pick<Voice, "engine" | "voiceId"> & { name: string; sounds: string };

const scratch = (voiceId: string, name: string, sounds: string): VoiceChoice => ({ engine: "scratch", voiceId, name, sounds });

/** The voices in engines/voice/voices.ts, in the words of a picker. A test keeps the two in step. */
export const VOICES: readonly VoiceChoice[] = [
  scratch("af_heart", "Heart", "Warm and natural"),
  scratch("af_bella", "Bella", "Bright and lively"),
  scratch("af_aoede", "Aoede", "Relaxed, a little lower"),
  scratch("af_kore", "Kore", "Low and steady"),
  scratch("af_nicole", "Nicole", "Close to a whisper"),
  scratch("bf_emma", "Emma", "British, calm and measured"),
  scratch("bf_isabella", "Isabella", "British, higher and crisp"),
  scratch("am_michael", "Michael", "Easy and natural"),
  scratch("am_puck", "Puck", "Quick and upbeat"),
  scratch("am_fenrir", "Fenrir", "Higher, full of energy"),
  scratch("am_onyx", "Onyx", "Very deep, a trailer voice"),
  scratch("bm_george", "George", "British, mature and proper"),
  scratch("bm_fable", "Fable", "British, a storyteller"),
  scratch("bm_lewis", "Lewis", "British, deep and dry"),
];

/**
 * The voices of the model that speaks on this computer: ALM's own, which every model has some voice for, and then whoever a model brings
 * along by itself. Those have only the name that the model gives them.
 */
export function voicesHere(own: Readonly<Record<string, string>> = {}): readonly VoiceChoice[] {
  const more = Object.keys(own).filter((id) => !VOICES.some(({ voiceId }) => voiceId === id));
  return [...VOICES, ...more.map((id) => scratch(id, nameOf(id), "From the model on this computer"))];
}

const nameOf = (id: string): string => id.split(/[_-]/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");

export const findVoice = (voice: Voice | undefined): VoiceChoice | undefined => VOICES.find(({ voiceId }) => voiceId === voice?.voiceId);
