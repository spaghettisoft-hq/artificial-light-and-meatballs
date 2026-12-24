import { useState } from "react";
import type { Store } from "../store";
import { keepLocal, readLocal } from "../store/local";

const PREFIX = "alm.draft.";

/** Words that are not in the studio yet. They stay on this device, so a crash or a reload brings them back. */
export const keep = (name: string, text: string | null): void => void keepLocal(PREFIX + name, text);

export const kept = (name: string): string | null => readLocal(PREFIX + name);

/**
 * What was typed is in a change now, so it doesn't have to stay here. It goes once that change would survive
 * a crash, or a page killed in between would have it in neither place. What he typed since stays.
 */
export function keepUntilSaved(store: Store, name: string): void {
  const typed = kept(name);
  if (typed !== null) store.whenSaved(() => kept(name) === typed && keep(name, null));
}

/** Like `useState` for the text of a field, but it outlives the field. Empty text is nothing to keep. */
export function useKept(name: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => kept(name) ?? "");
  return [
    text,
    (next) => {
      keep(name, next || null);
      setText(next);
    },
  ];
}
