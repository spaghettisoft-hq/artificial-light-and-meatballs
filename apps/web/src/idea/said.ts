import { keepLocal, readLocal } from "../store/local";
import type { Store } from "../store";

const KEY = "alm.idea-said.";

/** Where words he says to a film's idea go. */
export const ideaBox = (projectId: string): string => `film-idea:${projectId}`;

/**
 * Words he said into a film's idea, until the film has them safely. The note that they have landed is kept
 * on this device in the same moment, so a page killed right then has both or neither.
 */
export function keepSaid(store: Store, projectId: string, before: string, after: string): boolean {
  return keepWords(store, KEY + projectId, before, after);
}

/** For words that go into any field of the store. They are on the device before this returns, and go once the store has saved them. */
export function keepWords(store: Store, key: string, before: string, after: string): boolean {
  const text = JSON.stringify({ before, after });
  const isKept = keepLocal(key, text);
  store.whenSaved(() => readLocal(key) === text && keepLocal(key, null));
  return isKept;
}

/** Puts them in after a crash. If the idea is another one by now, it has them already or he went on without them. */
export function bringBack(store: Store, projectId: string): void {
  const idea = store.get("project", projectId)?.data.idea ?? "";
  bringWordsBack(store, KEY + projectId, idea, (after) => store.change("Say the idea", (tx) => tx.patch("project", projectId, { idea: after })));
}

/** The same for what `keepWords` kept. `now` is what the field says. */
export function bringWordsBack(store: Store, key: string, now: string, put: (words: string) => void): void {
  const found = readLocal(key);
  if (found === null) return;
  try {
    const { before, after } = JSON.parse(found) as { before?: unknown; after?: unknown };
    if (typeof after === "string" && now === before) put(after);
  } catch {
    // Nothing readable was left behind.
  }
  store.whenSaved(() => readLocal(key) === found && keepLocal(key, null));
}
