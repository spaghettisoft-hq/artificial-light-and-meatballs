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
  const key = KEY + projectId;
  const text = JSON.stringify({ before, after });
  const isKept = keepLocal(key, text);
  store.whenSaved(() => readLocal(key) === text && keepLocal(key, null));
  return isKept;
}

/** Puts them in after a crash. If the idea is another one by now, it has them already or he went on without them. */
export function bringBack(store: Store, projectId: string): void {
  const key = KEY + projectId;
  const found = readLocal(key);
  if (found === null) return;
  try {
    const { before, after } = JSON.parse(found) as { before?: unknown; after?: unknown };
    if (typeof after === "string" && (store.get("project", projectId)?.data.idea ?? "") === before) {
      store.change("Say the idea", (tx) => tx.patch("project", projectId, { idea: after }));
    }
  } catch {
    // Nothing readable was left behind.
  }
  store.whenSaved(() => readLocal(key) === found && keepLocal(key, null));
}
