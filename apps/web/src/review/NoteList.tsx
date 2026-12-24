import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useArrange } from "../motion";
import type { ProjectFilm } from "../player";
import { useStore } from "../store";
import { Button, IconButton } from "../ui";
import { X } from "../ui/icons";
import { deleteNote, dismissNote, reopenNote, sendNotes, takeNote } from "./actions";
import type { Note, NoteStage } from "./note-stage";
import { NoteRow } from "./NoteRow";
import { Proof } from "./Proof";
import type { Review } from "./use-review";

type NoteListProps = { review: Review; projectFilm: ProjectFilm; onDismiss: (note: Note) => void; onTake: (note: Note) => void };

/**
 * His own first, because he just wrote them. What is under way comes right after, so a note he sends
 * stays where he is looking and moves on when it is done.
 */
const PARTS: { title: string | null; stages: readonly NoteStage[] }[] = [
  { title: null, stages: ["draft", "accepted"] },
  { title: "With the crew", stages: ["working", "waiting"] },
  { title: "Back from the crew", stages: ["done", "failed"] },
  { title: "From the room", stages: ["guest"] },
  { title: "From the panel", stages: ["finding"] },
];

/** A quiet list beside the picture. Everything in it is waiting for somebody. */
export function NoteList({ review, projectFilm, onDismiss, onTake }: NoteListProps) {
  const { groups, selected } = review;
  const parts = PARTS.map(({ title, stages }) => ({ title, notes: stages.flatMap((stage) => groups[stage].map((note) => ({ note, stage }))) }));
  const shown = parts.filter(({ notes }) => notes.length > 0);
  const list = useRef<HTMLDivElement>(null);
  const order = shown.map(({ notes }) => notes.map(({ note }) => note.id).join()).join("|");
  // Before the rows start to move, because a row in the air is not where it will be.
  useLayoutEffect(() => {
    if (selected?.id) list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [selected?.id, order]);
  useArrange(list, order);

  return (
    <div className="note-list" ref={list}>
      {shown.map(({ title, notes }) => (
        <section key={title ?? "mine"} aria-label={title ?? "Not sent yet"}>
          {title && <h3>{title}</h3>}
          <ol>
            {notes.map(({ note, stage }) => (
              <Row key={note.id} {...{ note, stage, review, projectFilm, onDismiss, onTake }} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function Row({ note, stage, review, projectFilm, onDismiss, onTake }: NoteListProps & { note: Note; stage: NoteStage }) {
  const store = useStore();
  const { projectId } = projectFilm;
  const isOpen = review.selected?.id === note.id;
  const again = () => sendNotes(store, projectId, [note]);
  const parts: Partial<Record<NoteStage, { actions?: ReactNode; inside?: ReactNode }>> = {
    draft: { actions: <IconButton label="Delete note" icon={<X />} onClick={() => deleteNote(store, note)} /> },
    accepted: { actions: <IconButton label="Let it go" icon={<X />} onClick={() => dismissNote(store, note)} /> },
    guest: { inside: <Choice take="Send this one too" leave="Let it go" onTake={() => takeNote(store, note)} onLeave={() => dismissNote(store, note)} /> },
    finding: { inside: <Choice take="Accept" takeKeys="enter" leave="Dismiss" leaveKeys="backspace" onTake={() => onTake(note)} onLeave={() => onDismiss(note)} /> },
    failed: { inside: <Choice take="Send it again" leave="Forget it" onTake={again} onLeave={() => deleteNote(store, note)} /> },
    done: { inside: <Proof note={note} projectFilm={projectFilm} onAnswer={(text) => reopenNote(store, note, text)} /> },
  };
  return (
    <NoteRow note={note} stage={stage} film={review.film} projectId={projectId} isOpen={isOpen} onOpen={review.open} onAccept={stage === "finding" ? onTake : undefined} actions={parts[stage]?.actions}>
      {parts[stage]?.inside}
    </NoteRow>
  );
}

type ChoiceProps = { take: string; takeKeys?: string; leave: string; leaveKeys?: string; onTake: () => void; onLeave: () => void };

function Choice({ take, takeKeys, leave, leaveKeys, onTake, onLeave }: ChoiceProps) {
  return (
    <div className="note-choice">
      <Button onClick={onTake} {...(takeKeys && { keys: takeKeys })}>
        {take}
      </Button>
      <Button look="quiet" onClick={onLeave} {...(leaveKeys && { keys: leaveKeys })}>
        {leave}
      </Button>
    </div>
  );
}
