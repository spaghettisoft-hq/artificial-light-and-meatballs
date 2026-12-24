import type { DataOf } from "../protocol";
import type { AssetData, BeatData } from "./types";

/** Breath left after a voice before the next beat. */
export const VOICE_TAIL_FRAMES = 8;
/** Absorbs binary rounding, so 2.0000000001 frames is 2 and not 3. */
const EPSILON = 1e-6;

/** A word is a run of non-space characters with at least one letter or number. */
export function countWords(text: string): number {
  return text.split(/\s+/u).filter((part) => /[\p{Alphabetic}\p{N}]/u.test(part)).length;
}

/** 2.6 words per second, and never under a second. */
export function estimateFrames(text: string, fps: number): number {
  const spoken = Math.ceil((countWords(text) * fps * 10) / 26 - EPSILON);
  return Math.max(Math.round(fps), spoken);
}

/** Imported scripts write what a sign says as a line spoken by "On screen". */
export function isOnScreen(beat: Pick<BeatData, "speaker">): boolean {
  return beat.speaker?.trim().toLowerCase() === "on screen";
}

type ShotFacts = Pick<DataOf<"shot">, "camera" | "characterIds" | "leftOutIds" | "pickedTakeId" | "prompt">;
const CARD_WORDS = /\b(words?|text|titles?|cards?|slide|logo|black)\b/i;

/** What only a card is called. */
const IS_CARD = /\b(?:end|title|closing|final|plain|black) cards?\b|\b(?:words|text|letters|title|logo) on (?:a )?(?:plain |white |black)/i;
type SceneWords = Pick<DataOf<"scene">, "title" | "action">;

/**
 * Whether whoever speaks here is only heard, over a card. Its shot shows nobody and says nothing of a camera, and
 * it was said that they aren't in it, or the scene has nothing to see but a card. Without a shot nobody has said
 * who is seen, so the scene has to be called a card.
 */
export function isSpokenOver(beats: readonly Pick<BeatData, "action">[], shots: readonly ShotFacts[], { title, action }: SceneWords): boolean {
  if (shots.length === 0) return IS_CARD.test([title, action, ...beats.map((beat) => beat.action)].join(". "));
  const isBare = shots.every(({ camera, characterIds, prompt, pickedTakeId }) => !camera.trim() && !prompt.trim() && characterIds.length === 0 && pickedTakeId === undefined);
  return isBare && (shots.some(({ leftOutIds }) => leftOutIds?.length) || !action.trim() || CARD_WORDS.test(action));
}

/**
 * Whether a scene is a plain title card, which the film sets by itself: nothing but words on screen, with a
 * sound or a voice over it at most, and no shot says how we see it. A post on a phone is words on screen too, and a picture.
 */
export function isTitleCard(beats: readonly Pick<BeatData, "speaker" | "line" | "action">[], shots: readonly ShotFacts[], scene: SceneWords): boolean {
  const isHeard = isSpokenOver(beats, shots, scene);
  return beats.every((beat) => isOnScreen(beat) || (beat.line.trim() === "" ? cueOf(beat.action) !== undefined : isHeard)) && beats.some((beat) => isOnScreen(beat) && beat.line.trim() !== "") && !shots.some(({ camera, pickedTakeId }) => camera.trim() !== "" || pickedTakeId !== undefined);
}

/** What a line of the script asks to be heard, such as `SOUND: a door`. */
export const cueOf = (action: string): string | undefined => /^\s*sound\s*:\s*(.+)$/is.exec(action)?.[1];

/** A second to notice it, then three words a second, and never under two seconds. */
export function readingFrames(text: string, fps: number): number {
  const read = Math.ceil(((countWords(text) + 3) * fps) / 3 - EPSILON);
  return Math.max(Math.round(2 * fps), read);
}

/** How long a voice runs, rounded up to a whole frame. */
export function voiceFrames(asset: AssetData, fps: number): number | undefined {
  if (asset.durationMs !== undefined) return Math.ceil((asset.durationMs * fps) / 1000 - EPSILON);
  if (asset.frames !== undefined && asset.fps) {
    return Math.ceil((asset.frames * fps) / asset.fps - EPSILON);
  }
  return undefined;
}

/** How many whole film frames a clip can supply, rounded down. */
export function clipFrames(asset: AssetData, fps: number): number | undefined {
  if (asset.frames !== undefined) {
    return Math.floor((asset.frames * fps) / (asset.fps ?? fps) + EPSILON);
  }
  if (asset.durationMs !== undefined) return Math.floor((asset.durationMs * fps) / 1000 + EPSILON);
  return undefined;
}

/** The length of a beat, not counting the gap before it. */
export function beatFrames(beat: BeatData, voice: AssetData | undefined, fps: number): number {
  if (beat.advance.type === "frames") return Math.max(1, Math.round(beat.advance.frames));
  if (isOnScreen(beat)) return readingFrames(beat.line, fps);
  const spoken = voice ? voiceFrames(voice, fps) : undefined;
  return spoken === undefined ? estimateFrames(beat.line, fps) : spoken + VOICE_TAIL_FRAMES;
}
