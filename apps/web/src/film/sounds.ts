import { choosePicture, type SourceChoice } from "./choose";
import type { BeatSpan, Segment, SoundClip } from "./film";
import { PICTURE_TRACK, SOUND_TRACK, VOICE_TRACK } from "./film";
import { soundIn } from "./look";
import type { SceneInput } from "./scene";
import { audibleSounds, hasSound } from "./slice";
import { isOnScreen, voiceFrames } from "./timing";
import type { AssetData } from "./types";
import { voiceOf } from "./voice";

/** The sound clip of a beat's voice. */
export const voiceId = (beatId: string): string => `${VOICE_TRACK}/${beatId}`;

/**
 * Each beat has one sound, and one of the brand's goes over what the footage has. `voiceOf` decides whether it is a voice or the footage's own. The
 * pause after a beat belongs to it, so a voiced line is followed by silence.
 */
export function sceneSounds(
  input: SceneInput,
  beats: readonly BeatSpan[],
  segments: readonly Segment[],
  end: number,
): SoundClip[] {
  if (!beats.length) return merge(footageSounds(input, segments, input.at, end, false));
  return merge(
    beats.flatMap((beat, position) => {
      const entity = input.beats[position];
      const cue = entity && !entity.data.line.trim() ? soundIn(input.kit, entity.data.action, input.index) : undefined;
      const voice = entity && voiceSound(input, beat, voiceOf(input, entity));
      if (voice && !cue) return [voice];
      const from = position === 0 ? input.at : beat.at;
      const until = beats[position + 1]?.at ?? end;
      const footage = footageSounds(input, segments, from, until, !isOnScreen(beat) && beat.line.trim() !== "");
      return cue ? [kitSound(input, voiceId(beat.id), beat.at, cue), ...footage] : footage;
    }),
  );
}

function voiceSound({ fps, index }: SceneInput, beat: BeatSpan, assetId: string | undefined): SoundClip | undefined {
  const voice = index.asset(assetId);
  if (!assetId || !voice) return undefined;
  const frames = voiceFrames(voice, fps) ?? beat.frames;
  const place = { trackId: VOICE_TRACK, assetId, at: beat.at, frames, in: 0 };
  return { ...SOUND, ...place, id: voiceId(beat.id), speech: true };
}

/** One of the brand's own sounds, whole. */
export function kitSound({ fps, table }: SceneInput, id: string, at: number, { id: assetId, data }: { id: string; data: AssetData }): SoundClip {
  table.use(assetId, "audio");
  return { ...SOUND, id: `${SOUND_TRACK}/${id}`, trackId: SOUND_TRACK, assetId, at, frames: voiceFrames(data, fps) ?? fps, in: 0, speech: false };
}

/** What a film of the kit's own sounds like. */
export function fileSound({ index }: Pick<SceneInput, "index">, { id, at, frames, picture }: Segment): SoundClip[] {
  if (picture.type !== "video" || !hasSound(index.asset(picture.assetId))) return [];
  return [{ ...SOUND, id: `${PICTURE_TRACK}/${id}`, trackId: PICTURE_TRACK, assetId: picture.assetId, at, frames, in: 0, speech: false }];
}

/** Joins pieces of one recording that touch, so there is no seam to hear. */
function merge(sounds: readonly SoundClip[]): SoundClip[] {
  const merged: SoundClip[] = [];
  for (const sound of sounds) {
    const before = merged.findLast((other) => continues(other, sound));
    if (!before) {
      merged.push({ ...sound });
      continue;
    }
    before.frames += sound.frames;
    before.fadeOut = sound.fadeOut;
  }
  return merged;
}

const SOUND = { gainDb: 0, fadeIn: 0, fadeOut: 0 };

function continues(a: SoundClip, b: SoundClip): boolean {
  return (
    a.trackId === b.trackId &&
    a.assetId === b.assetId &&
    a.speech === b.speech &&
    a.gainDb === b.gainDb &&
    a.at + a.frames === b.at &&
    a.in + a.frames === b.in
  );
}

/** The sound that came with the picture between two frames. */
function footageSounds(
  input: SceneInput,
  segments: readonly Segment[],
  from: number,
  until: number,
  speech: boolean,
): SoundClip[] {
  const { table, scene } = input;
  const sounds: SoundClip[] = [];
  for (const segment of segments) {
    const at = Math.max(segment.at, from);
    const end = Math.min(segment.at + segment.frames, until);
    const { picture } = segment;
    if (end <= at || !segment.takeId || picture.type !== "video" || picture.hold) continue;
    if (!hasSound(input.index.asset(picture.assetId))) continue;
    sounds.push({
      ...SOUND,
      id: `${PICTURE_TRACK}/${segment.id}@${at - segment.at}`,
      trackId: PICTURE_TRACK,
      assetId: picture.assetId,
      at,
      frames: end - at,
      in: picture.in + at - segment.at,
      speech,
    });
  }
  for (const run of sourceRuns(input, segments)) {
    const at = Math.max(run.at, from);
    const end = Math.min(run.at + run.frames, until);
    if (end <= at) continue;
    const { film, start } = run.choice;
    for (const sound of audibleSounds(film, start + at - input.at, end - at, table)) {
      sounds.push({
        ...sound,
        id: `${scene.id}/${at - input.at}/${sound.id}`,
        trackId: PICTURE_TRACK,
        at: sound.at + at,
      });
    }
  }
  return sounds;
}

function sourceRuns(
  input: SceneInput,
  segments: readonly Segment[],
): Array<{ choice: SourceChoice; at: number; frames: number }> {
  const choice = choosePicture(input, undefined);
  if (choice.type !== "source") return [];
  const length = choice.end - choice.start;
  return segments
    .filter((segment) => segment.id.startsWith(choice.key))
    .map(({ at, frames }) => ({ choice, at, frames: Math.min(frames, input.at + length - at) }));
}
