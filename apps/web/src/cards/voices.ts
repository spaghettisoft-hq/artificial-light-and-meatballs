import { findVoice } from "../cast/voices";
import { type ScratchVoice, Voices } from "../film";
import type { Casting } from "../film/casting";
import { EntityIndex } from "../film/index-entities";
import type { EntityOf } from "../protocol";
import type { Store } from "../store";
import { recordingOn, timesOf } from "../story/read";

let last: { inputs: readonly unknown[]; casting: Casting; voices: ReadonlyMap<string, ScratchVoice> } | undefined;

/** Who says what in a film, and how. The store hands back the same lists until something in them changes. */
function readCast(store: Store, projectId: string): NonNullable<typeof last> {
  const [project, beats, cast] = [store.get("project", projectId), store.list("beat", projectId), store.list("character")];
  // A drawing says whom a name means here, and a shot can link somebody.
  const [takes, shots] = [store.list("take", projectId), store.list("shot", projectId)];
  const inputs = [projectId, project?.data.voices, project?.data.casting, beats, cast, takes, shots];
  if (last && inputs.every((input, index) => input === last?.inputs[index])) return last;
  const { casting } = new Voices(new EntityIndex([...(project ? [project] : []), ...beats, ...cast, ...takes, ...shots]), projectId);
  const voices = new Map(beats.flatMap((beat) => (beat.data.speaker?.trim() ? [[beat.data.speaker.trim(), casting.voiceOf(beat)] as const] : [])));
  last = { inputs, casting, voices };
  return last;
}

/** The rough voice of everybody who speaks in a film, by the name in the script. */
export const voicesOf = (store: Store, projectId: string): ReadonlyMap<string, ScratchVoice> => readCast(store, projectId).voices;
/** Who says each line and how. */
export const castingOf = (store: Store, projectId: string): Casting => readCast(store, projectId).casting;

/** The sounds there are of a line as it should be said now. */
export function soundsOf(store: Store, beat: EntityOf<"beat">): string[] {
  const { voiceId, speed } = castingOf(store, beat.projectId ?? "").voiceFor(beat);
  const made = store.list("job", beat.projectId).filter(({ data: { type, input } }) => {
    const voice = input.voice as Partial<ScratchVoice> | undefined;
    return type === "voice" && input.text === beat.data.line.trim() && voice?.voiceId === voiceId && (voice.speed ?? 1) === speed;
  });
  return made.map(({ data }) => data.result?.assetId).filter((id): id is string => typeof id === "string" && store.get("asset", id) !== undefined);
}

/** Whether a line still has the sound of an older voice on it, because the new one isn't made yet. */
export function hasOldVoice(store: Store, beat: EntityOf<"beat">): boolean {
  const { voiceAssetId } = beat.data;
  return voiceAssetId !== undefined && timesOf(store, beat.projectId ?? "").voices.get(beat.id) === voiceAssetId && !recordingOn(store, beat) && !soundsOf(store, beat).includes(voiceAssetId);
}

/** The same in words, for the crew. */
export const voicesIn = (store: Store, projectId: string): ReadonlyMap<string, string> =>
  new Map([...voicesOf(store, projectId)].map(([name, voice]) => [name, `${findVoice(voice)?.name ?? voice.voiceId}${voice.speed === 1 ? "" : `, ${voice.speed}`}`]));
