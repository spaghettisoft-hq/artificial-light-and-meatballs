import { useEffect, useRef, useState } from "react";
import { isAllSaid, useTalk } from "../memo";
import { moveTo } from "../shell/router";
import { type Store, useStore } from "../store";
import { ideaBox, keepSaid } from "./said";

type Begin = (store: Store, projectId: string) => void;

/** A film's idea as a field to write and talk in, and what can begin with it. Give `field` and `onText` to its `EditableText`. */
export function useFilmIdea(projectId: string, isMain: boolean) {
  const store = useStore();
  const field = useRef<HTMLTextAreaElement>(null);
  /** What was in the field before the newest letters or words. */
  const before = useRef("");
  const { talking, ...talk } = useTalk({ box: ideaBox(projectId), field, save: (all) => keepSaid(store, projectId, before.current, all), isMain, hasParagraphs: true });
  /** What he pressed. It waits for the last words he said, or the writers would begin without them. */
  const [next, setNext] = useState<{ begin: Begin; view: string | undefined }>();
  const isAllHere = isAllSaid(talking);
  useEffect(() => {
    if (!next || !isAllHere) return;
    setNext(undefined);
    // Something is missing, and he should see that before it goes.
    if (talking.isMissing) return;
    next.begin(store, projectId);
    moveTo({ view: next.view });
  }, [next, isAllHere, talking.isMissing, store, projectId]);
  return {
    field,
    talking,
    talk,
    isStarting: next !== undefined,
    /** `view` is where in Script he sees it. Without one he reads along with whoever writes. */
    start: (begin: Begin, view?: string) => {
      talk.stop();
      setNext({ begin, view });
    },
    onText: (text: string, base: string): boolean => {
      before.current = base;
      talk.follow(base, text);
      return false;
    },
  };
}
