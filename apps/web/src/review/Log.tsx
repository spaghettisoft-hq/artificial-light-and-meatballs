import type { Film } from "../film";
import { EmptyState } from "../ui";
import { NO_REASON } from "./actions";
import type { Note } from "./note-stage";
import { NoteRow } from "./NoteRow";
import { Answer } from "./Answer";

type LogProps = { notes: readonly Note[]; film: Film | undefined; projectId: string; selectedId: string | undefined; onOpen: (note: Note) => void; onAnswer: (note: Note, text: string) => void };

/** Every note that is over, latest first. */
export function Log({ notes, film, projectId, selectedId, onOpen, onAnswer }: LogProps) {
  if (notes.length === 0) return <EmptyState line="Nothing is finished yet. Notes come here once you have seen them done." />;
  return (
    <section className="note-list" aria-label="Every note so far">
      <h3>Every note so far</h3>
      <ol>
        {notes.map((note) => (
          <NoteRow key={note.id} note={note} stage="log" film={film} projectId={projectId} isOpen={note.id === selectedId} onOpen={onOpen}>
            {note.data.state === "superseded" ? <p className="note-reply">{whyNot(note)}</p> : <Answer noteId={note.id} onAnswer={(text) => onAnswer(note, text)} />}
          </NoteRow>
        ))}
      </ol>
    </section>
  );
}

function whyNot({ data: { dismissedWhy } }: Note): string {
  return dismissedWhy && dismissedWhy !== NO_REASON ? `Dismissed: ${dismissedWhy}` : "Dismissed.";
}
