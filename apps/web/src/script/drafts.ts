import type { Store } from "../store";
import { keepIdea, setReason } from "../story/alternates";

/** Words typed under a line that are not part of the script yet: a new idea, or why another was passed on. */
export type Draft = { beatId: string; text: string; reasonFor?: string };

/** Each has a place of its own, so writing one never costs him another that still waits to be put away. */
const KEY = "alm.line-draft";
const keyOf = ({ beatId, reasonFor = "" }: Pick<Draft, "beatId" | "reasonFor">): string => `${KEY}/${beatId}/${reasonFor}`;

/** Runs on every keystroke, because a crash must not take an idea with it. */
export function saveDraft(draft: Draft): void {
  try {
    if (draft.text.trim()) localStorage.setItem(keyOf(draft), JSON.stringify(draft));
    else localStorage.removeItem(keyOf(draft));
  } catch {
    // Without storage it is still kept when he leaves the field.
  }
}

/** Puts what he typed under its line. False when the line is not here to put it under. */
export function putAway(store: Store, draft: Draft): boolean {
  if (!store.get("beat", draft.beatId)) return false;
  if (draft.reasonFor === undefined) keepIdea(store, draft.beatId, draft.text);
  else setReason(store, draft.beatId, draft.reasonFor, draft.text);
  try {
    localStorage.removeItem(keyOf(draft));
  } catch {
    // It was never stored either.
  }
  return true;
}

/** After a crash or a reload, unfinished words join the others under their lines. */
export function recoverDrafts(store: Store): void {
  try {
    for (const key of Object.keys({ ...localStorage })) {
      if (!key.startsWith(KEY)) continue;
      const saved = read(key);
      if (saved && putAway(store, saved)) localStorage.removeItem(key);
    }
  } catch {
    // Nothing readable was left behind.
  }
}

function read(key: string): Draft | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return isDraft(value) ? value : null;
  } catch {
    return null;
  }
}

function isDraft(value: unknown): value is Draft {
  if (typeof value !== "object" || value === null) return false;
  const { beatId, text, reasonFor }: Partial<Record<keyof Draft, unknown>> = value;
  return typeof beatId === "string" && typeof text === "string" && (reasonFor === undefined || typeof reasonFor === "string");
}
