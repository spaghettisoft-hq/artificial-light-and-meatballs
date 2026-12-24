import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { olderLine, olderThanNow, useStore } from "../store";

const SAVE_MS = 300;
/** One line, and what it said before he began. */
export type Typed = Record<string, { words: string; base: string }>;

type Typing = { draft: Typed | null; type: (slot: string, words: string, base: string) => void; finish: () => void };

/**
 * Words typed on a picture. Each letter is on disk at once, and a pause in the typing makes
 * one step that Cmd+Z takes back. What a crash cut off is saved the next time the picture is opened.
 *
 * `id` is the cut the words are on. It stays while he types, even if somebody deletes it, and then the
 * studio asks him about his words. `save` gets what each line said before, because somebody else may have
 * written there since, and says whether it could keep the words. If it couldn't, they stay here. `says` is
 * what a line says by now, in the cut he is on or in the one he asks for.
 */
export function useTyped(id: string, save: (typed: Typed) => boolean, says: (slot: string, cutId?: string) => string | undefined): Typing {
  const store = useStore();
  const [draft, setDraft] = useState<Typed | null>(null);
  const latest = useRef<{ draft: Typed | null; save: typeof save; says: typeof says; timer: number; release?: (() => void) | undefined }>({ draft: null, save, says, timer: 0 });
  useEffect(() => {
    latest.current.save = save;
    latest.current.says = says;
  });

  const finish = useCallback(() => {
    const { current } = latest;
    window.clearTimeout(current.timer);
    if (!current.draft) return;
    const done = current.draft;
    current.draft = null;
    if (current.save(done)) store.typed.letGo(store.typed.on(id).filter(({ seen, slot, words }) => !seen && done[slot]?.words === words));
    // Not before the words are in the store, because from then on they hold the cut themselves.
    current.release?.();
    current.release = undefined;
    setDraft(null);
  }, [store, id]);

  const type = useCallback(
    (slot: string, words: string, base: string) => {
      const { current } = latest;
      current.release ??= store.pin(id);
      current.draft = { ...current.draft, [slot]: { words, base: current.draft?.[slot]?.base ?? base } };
      store.typed.keep({ cutId: id, slot, words, before: base, says: current.says(slot, id) });
      setDraft(current.draft);
      window.clearTimeout(current.timer);
      current.timer = window.setTimeout(finish, SAVE_MS);
    },
    [store, id, finish],
  );

  useEffect(() => {
    let isHere = true;
    void store.typed.take((line) => line.cutId === id && !line.seen).then((lines) => {
      if (!isHere) return;
      // One at a time, in the order he wrote them. Two tabs can have left the same line, and the newest words are the last.
      const isOlder = olderThanNow(lines, ({ slot }) => latest.current.says(slot));
      // The page has to know what a line went over before the next one, or it asks him only about the last.
      const put = (slot: string, words: string, base: string) => flushSync(() => latest.current.save({ [slot]: { words, base } }));
      for (const line of lines) {
        const { slot, words, before } = line;
        const now = latest.current.says(slot);
        const isUnder = isOlder(line, now);
        if (!put(slot, words, isUnder ? now : before)) continue;
        store.typed.letGo([line]);
        if (!isUnder) continue;
        put(slot, now, words);
        store.say(olderLine(words, now));
      }
    });
    // Before the store writes down what it has not sent.
    window.addEventListener("pagehide", finish, { capture: true });
    // Undo has to find his last words in the store, or it takes back the step before them.
    const beforeUndo = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && finish();
    window.addEventListener("keydown", beforeUndo, { capture: true });
    return () => {
      isHere = false;
      window.removeEventListener("keydown", beforeUndo, { capture: true });
      window.removeEventListener("pagehide", finish, { capture: true });
      finish();
    };
  }, [store, id, finish]);

  return { draft, type, finish };
}
