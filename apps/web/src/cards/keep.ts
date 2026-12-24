import { useSyncExternalStore } from "react";
import { keepLocal, keysLocal, readLocal } from "../store/local";
import { type CardNote, cardNote, EMPTY, hasSaid, type Heard, type Mark, type Picture, withHeard, withMark } from "./note";

const KEY = "alm.card.";
const listeners = new Set<() => void>();
/** What was read last, so the same note stays the same object. */
const read = new Map<string, { text: string | null; note: CardNote }>();

/** Scenes he said something about that nobody has dealt with, in every film. */
export const scenesWithNotes = (): string[] => keysLocal(KEY).map((key) => key.slice(KEY.length)).filter((id) => !id.startsWith("typed."));

/** What he said and drew about a scene so far. It is on this device from the first line of a mark on. */
export function noteOn(sceneId: string): CardNote {
  const text = readLocal(KEY + sceneId);
  const known = read.get(sceneId);
  if (known && known.text === text) return known.note;
  const note = parsed(text);
  read.set(sceneId, { text, note });
  return note;
}

function parsed(text: string | null): CardNote {
  try {
    return cardNote.safeParse(JSON.parse(text ?? "null")).data ?? EMPTY;
  } catch {
    return EMPTY;
  }
}

/**
 * Changes what is kept, from what is there now. Another window may have added to it. False when this device
 * won't keep it. Then it is on the screen as long as the page is.
 */
export function changeNote(sceneId: string, next: (note: CardNote) => CardNote): boolean {
  const note = next(noteOn(sceneId));
  const isEmpty = !hasSaid(note) && !note.left && !note.why;
  const isKept = keepLocal(KEY + sceneId, isEmpty ? null : JSON.stringify(note));
  for (const listener of [...listeners]) listener();
  return isKept;
}

/** Hears about every change to a note, here or in another window. */
export function onNotes(listener: () => void): () => void {
  window.addEventListener("storage", listener);
  listeners.add(listener);
  return () => {
    window.removeEventListener("storage", listener);
    listeners.delete(listener);
  };
}

/** One that is dealt with is over, and whatever he says now begins another. */
export const openOf = (note: CardNote): CardNote => (note.sent ? EMPTY : note);

/** A phrase he said, for `onHeard`. On `true` its recording is deleted. */
export const hear = (sceneId: string, heard: Heard): boolean => changeNote(sceneId, (note) => withHeard({ ...openOf(note), isBack: undefined, why: undefined }, heard));
/** A mark, again and again while he draws it. On another picture than before, the old marks would lie on something else. */
export const draw = (sceneId: string, mark: Mark, takeId?: string): boolean =>
  changeNote(sceneId, (each) => {
    const note = openOf(each);
    return withMark({ ...note, takeId, marks: note.takeId === takeId ? note.marks : [] }, mark);
  });
/** A picture he puts with what he says. */
export const putPicture = (sceneId: string, picture: Picture): boolean =>
  changeNote(sceneId, (each) => {
    const note = openOf(each);
    return { ...note, isBack: undefined, why: undefined, pictures: [...(note.pictures ?? []), picture] };
  });
/** The studio has the file. */
export const bringPicture = (sceneId: string, id: string, assetId: string): boolean =>
  changeNote(sceneId, (note) => ({ ...note, pictures: note.pictures?.map((each) => (each.id === id ? { ...each, assetId } : each)) }));
/** Without this one. When it never got here, `why` says so, and nothing is drawn as if he had not put it there. */
export const dropPicture = (sceneId: string, id: string, why?: string): boolean =>
  changeNote(sceneId, (note) => {
    const pictures = note.pictures?.filter((each) => each.id !== id);
    if (pictures?.length === note.pictures?.length) return note;
    return { ...note, pictures: pictures?.length ? pictures : undefined, ...(why && { why, left: undefined, isBack: true }) };
  });
/** It is sent, and the next one starts empty. */
export const clearNote = (sceneId: string): boolean => changeNote(sceneId, () => EMPTY);

export const useCardNote = (sceneId: string): CardNote => useSyncExternalStore(onNotes, () => noteOn(sceneId));
