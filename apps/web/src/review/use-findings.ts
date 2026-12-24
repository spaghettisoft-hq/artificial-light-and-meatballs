import { useState } from "react";
import { useStore } from "../store";
import { dismissNote, takeNote } from "./actions";
import type { Note } from "./note-stage";
import type { Review } from "./use-review";

export type Findings = ReturnType<typeof useFindings>;

/** Takes the panel's findings one after another. Each answer opens the next one, so it is one key each. */
export function useFindings({ groups, selected, open, close }: Review) {
  const store = useStore();
  /** The last one he threw out, so he can say why if he likes. */
  const [dismissed, setDismissed] = useState<Note | null>(null);
  const decide = (note: Note, act: (note: Note) => void) => {
    const at = groups.finding.findIndex(({ id }) => id === note.id);
    const next = groups.finding[at + 1] ?? groups.finding[at - 1];
    act(note);
    if (next) open(next);
    else close();
  };
  return {
    current: groups.finding.find(({ id }) => id === selected?.id),
    accept: (note: Note) => decide(note, (each) => takeNote(store, each)),
    dismiss: (note: Note) =>
      decide(note, (each) => {
        dismissNote(store, each);
        setDismissed(each);
      }),
    dismissed,
    forget: () => setDismissed(null),
  };
}
