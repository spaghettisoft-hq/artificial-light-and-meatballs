export type ScratchVoice = {
  /** What `character.voice.voiceId` holds. */
  id: string;
  name: string;
  /** For the picker, as a person would say it. */
  description: string;
  gender: "female" | "male";
  accent: "American" | "British";
};

const voice = (
  id: string,
  name: string,
  gender: ScratchVoice["gender"],
  accent: ScratchVoice["accent"],
  description: string,
): ScratchVoice => ({ id, name, description, gender, accent });

/**
 * Kokoro's clearest voices, best first in each group. A speech recogniser understood all of them. The
 * descriptions come from measured pitch and pace and Kokoro's own notes, so change any that sound wrong.
 */
export const SCRATCH_VOICES: readonly ScratchVoice[] = [
  voice("af_heart", "Heart", "female", "American", "Warm and natural. The best all-rounder."),
  voice("af_bella", "Bella", "female", "American", "Bright and lively."),
  voice("af_aoede", "Aoede", "female", "American", "Relaxed, a little lower."),
  voice("af_kore", "Kore", "female", "American", "Low and steady."),
  voice("af_nicole", "Nicole", "female", "American", "Close to a whisper, and slow."),
  voice("bf_emma", "Emma", "female", "British", "Calm and measured."),
  voice("bf_isabella", "Isabella", "female", "British", "Higher and crisp."),
  voice("am_michael", "Michael", "male", "American", "Easy and natural. The best male all-rounder."),
  voice("am_puck", "Puck", "male", "American", "Quick and upbeat."),
  voice("am_fenrir", "Fenrir", "male", "American", "Higher and full of energy."),
  voice("am_onyx", "Onyx", "male", "American", "Very deep. A trailer voice."),
  voice("bm_george", "George", "male", "British", "Mature and proper."),
  voice("bm_fable", "Fable", "male", "British", "A storyteller."),
  voice("bm_lewis", "Lewis", "male", "British", "Deep and dry."),
];

export const DEFAULT_VOICE = "af_heart";

export function findVoice(id: string): ScratchVoice | undefined {
  return SCRATCH_VOICES.find((one) => one.id === id);
}
