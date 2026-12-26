import { peopleHere } from "../cast/parts";
import paidVoices from "../cast/paid-voices.json";
import type { EntityOf, Recipe } from "../protocol";
import type { Store } from "../store";
import { PROVIDER } from "./models/models";
import type { Job } from "./read";
import { canonicalPrompt } from "./sanitize";

export type PaidVoice = { id: string; name: string };
export const PAID_VOICES: readonly PaidVoice[] = paidVoices;
export const voiceNamed = (id: string | undefined): PaidVoice | undefined => PAID_VOICES.find((voice) => voice.id === id);

type Beat = EntityOf<"beat">;

/** The words that are said. A direction in brackets, such as "(whispers)", is not one of them. */
export const spokenIn = ({ data: { line } }: Beat): string => line.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();

/** Whether anybody says this line. A sign is read, not said. */
export const isSpoken = (beat: Beat): boolean => /[\p{L}\p{N}]/u.test(spokenIn(beat)) && beat.data.speaker?.trim().toLowerCase() !== "on screen";

export function voiceRecipe(beat: Beat, voiceId: string): Recipe {
  return {
    provider: PROVIDER,
    model: "text2speech_v2",
    prompt: canonicalPrompt(spokenIn(beat), true),
    params: { variant: "elevenlabs", voice_id: voiceId, voice_type: "preset" },
    referenceAssetIds: [],
  };
}

export function speakerOf(store: Store, beat: Beat): EntityOf<"character"> | undefined {
  const { characterId, speaker } = beat.data;
  const name = speaker?.trim().toLowerCase();
  const cast = peopleHere(store, beat.projectId);
  return store.get("character", characterId) ?? cast.find(({ data }) => name && data.name.toLowerCase() === name);
}

export type Recording = { type: "none" | "real" } | { type: "running"; message: string } | { type: "unknown"; job: Job } | { type: "failed"; why: string };

/** What a line has: a real voice, one on its way, or none yet. */
export function recordingOf(store: Store, beat: Beat): Recording {
  const jobs = store.list("job", beat.projectId).filter(({ data }) => data.type === "generate" && data.input.beatId === beat.id);
  // Whatever came after it says nothing about what it cost.
  const lost = jobs.find(({ data }) => data.paid?.state === "unknown");
  if (lost) return { type: "unknown", job: lost };
  const job = jobs.at(-1);
  if (job?.data.status === "queued" || job?.data.status === "running") return { type: "running", message: job.data.progress?.message ?? "Next in line" };
  if (job?.data.status === "failed") return { type: "failed", why: job.data.error ?? "That didn’t work." };
  const skipped = job?.data.result?.skipped;
  if (typeof skipped === "string") return { type: "failed", why: skipped };
  const voice = store.get("asset", beat.data.voiceAssetId);
  return { type: voice && voice.data.origin !== "scratch" ? "real" : "none" };
}
