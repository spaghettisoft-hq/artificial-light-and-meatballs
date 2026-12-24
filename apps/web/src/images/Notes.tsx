import "../review/review.css";
import { useRef } from "react";
import { deleteNote, leaveNote } from "../review/actions";
import { stageOf } from "../review/note-stage";
import { NoteRow } from "../review/NoteRow";
import { DraftText } from "../shell/DraftText";
import { useStore } from "../store";
import { IconButton } from "../ui";
import { X } from "../ui/icons";
import type { Noting } from "./noting";

const NOBODY = { busy: new Set<string>(), stopped: new Map<string, string>() };

/** What is wrong with this picture, and where. The same notes as in a film's Review. */
export function Notes({ noting }: { noting: Noting }) {
  const store = useStore();
  const field = useRef<HTMLDivElement>(null);
  const { projectId, cutId, isOn, region, notes, open, stop, look } = noting;
  if (!isOn && notes.length === 0) return null;
  return (
    <section className="picture-notes" aria-label="Notes">
      {isOn && (
        <div
          className="composer"
          data-open=""
          ref={(element) => {
            field.current = element;
            element?.querySelector("textarea")?.focus({ preventScroll: true });
          }}
        >
          <div className="composer-field">
            <DraftText
              adds
              name={`note.${cutId}`}
              label="Write a note"
              placeholder="What’s wrong here?"
              value=""
              onFinish={(body) => {
                leaveNote(store, projectId, { body, target: { cutId, ...(region && { region }) }, source: "owner" });
                stop();
              }}
            />
          </div>
          <div className="composer-about">
            <span className="composer-what">{region ? "Where you pointed" : "Drag on the picture to point at a part of it"}</span>
          </div>
        </div>
      )}
      <ol className="note-list">
        {notes.map((note) => (
          <NoteRow
            key={note.id}
            note={note}
            stage={stageOf(note, NOBODY)}
            film={undefined}
            projectId={projectId}
            isOpen={open?.id === note.id}
            onOpen={(each) => look(open?.id === each.id ? undefined : each)}
            actions={<IconButton label="Delete note" icon={<X />} onClick={() => deleteNote(store, note)} />}
          />
        ))}
      </ol>
    </section>
  );
}
