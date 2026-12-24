import { peopleHere, speakerOf } from "../cast/parts";
import { peopleOf, plainName } from "../film";
import type { EntityOf } from "../protocol";
import type { Store } from "../store";

export type Speaker = { name: string; characterId?: string };

/** Everybody who can speak: the cast first, then whoever already has the most lines. */
export function speakersOf(store: Store, projectId: string): Speaker[] {
  const found = new Map<string, Speaker>();
  const add = (speaker: Speaker) => {
    const key = speaker.name.trim().toLowerCase();
    if (key && !found.has(key)) found.set(key, speaker);
  };
  for (const { id, data } of peopleHere(store, projectId)) add({ name: data.name, characterId: id });
  const lines = new Map<string, number>();
  for (const { data } of store.list("beat", projectId)) if (data.speaker) lines.set(data.speaker, (lines.get(data.speaker) ?? 0) + 1);
  for (const [name] of [...lines].sort(([, a], [, b]) => b - a)) add({ name });
  return [...found.values()];
}

/** Whoever else in the cast has the very name this line has. Typing it means whom the film has, so he can only pick them. */
export function namesakesOf(store: Store, beat: EntityOf<"beat">): Speaker[] {
  const name = plainName(beat.data.speaker ?? "");
  const who = speakerOf(store, beat)?.id;
  const all = peopleOf(store.list("character"), store.get("project", beat.projectId));
  return all.filter(({ id, data }) => name !== "" && plainName(data.name) === name && id !== who).map(({ id, data }) => ({ name: data.name, characterId: id }));
}

/** The same person under the name already in use, so "GAIL" and "Gail" stay one speaker. */
export function speakerNamed(speakers: readonly Speaker[], typed: string): Speaker {
  const name = typed.trim();
  return speakers.find((each) => each.name.toLowerCase() === name.toLowerCase()) ?? { name };
}

export const speakerPatch = ({ name, characterId }: Speaker) => ({ speaker: name || null, characterId: characterId ?? null });

/**
 * A name as he typed it, with whoever in the cast has that name, or nobody. The link says who speaks, so
 * a name must never change without it.
 */
export function speakerLink(store: Store, projectId: string, typed: string): ReturnType<typeof speakerPatch> {
  // His own spelling is in the script already, and must not count as somebody else who has it.
  const others = speakersOf(store, projectId).filter(({ name }) => name !== typed);
  const known = speakersOf(store, projectId).find(({ name, characterId }) => characterId && name === typed);
  return speakerPatch(known ?? speakerNamed(others, typed));
}

/** Reads the "GAIL:" that was just typed in front of a line. */
export function typedSpeaker(text: string, speakers: readonly Speaker[]): { speaker: Speaker; rest: string } | null {
  const match = /^\s*(\p{L}[\p{L}\p{N} .'’&-]{0,38})(?:\s*):\s?([\s\S]*)$/u.exec(text);
  const [, name, rest] = match ?? [];
  if (!name || rest === undefined) return null;
  const speaker = speakerNamed(speakers, name);
  const known = speakers.includes(speaker);
  const caps = name.trim().length > 1 && name === name.toUpperCase();
  return known || caps ? { speaker, rest } : null;
}

/** What would finish the name being typed, such as "il" after "Ga". */
export function completeSpeaker(text: string, speakers: readonly Speaker[]): Speaker | null {
  const typed = text.trimStart().toLowerCase();
  if (typed.length < 2 || typed.length > 38) return null;
  return speakers.find(({ name }) => name.length > typed.length && name.toLowerCase().startsWith(typed)) ?? null;
}
