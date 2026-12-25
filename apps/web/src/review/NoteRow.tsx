import type { ReactNode } from "react";
import { PanelSeat } from "../art";
import { type Film, noteFrame } from "../film";
import { EditableText } from "../shell/EditableText";
import { hrefTo } from "../shell/router";
import { useSelect } from "../store";
import { StatusWord, Timecode } from "../ui";
import { BareButton } from "../ui/Button";
import { LIVE } from "./CutBar";
import type { Note, NoteStage } from "./note-stage";
import { SEATS, seatOf } from "./seats";
import { is } from "../ui/is";

type NoteRowProps = {
  note: Note;
  stage: NoteStage;
  film: Film | undefined;
  projectId: string;
  isOpen: boolean;
  onOpen: (note: Note) => void;
  /** Return on a row that is open already. */
  onAccept?: ((note: Note) => void) | undefined;
  /** Buttons for it, shown when it is open or under the pointer. */
  actions?: ReactNode;
  /** What an open note has to show. */
  children?: ReactNode;
};

/** One note: where it is, what it says and what came of it. */
export function NoteRow({ note, stage, film, projectId, isOpen, onOpen, onAccept, actions, children }: NoteRowProps) {
  const { id, data } = note;
  const seat = seatOf(data);
  const [headline = "", ...rest] = data.body.split("\n");
  const said = rest.join("\n").trim();
  return (
    <li
      className="note"
      {...is("note", id)}
      data-arrange={id}
      data-stage={stage}
      aria-current={isOpen ? "true" : undefined}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button, a, textarea, label")) return;
        onOpen(note);
      }}
    >
      {seat && <PanelSeat seat={seat} size={34} />}
      <div className="note-words">
        <p className="note-place">
          <Place note={note} film={film} projectId={projectId} onOpen={onOpen} />
          <Who note={note} />
          <State stage={stage} isOpen={isOpen} severity={stage === "finding" ? data.severity : undefined} />
        </p>
        {stage === "draft" ? (
          <EditableText kind="note" id={id} field="body" label="Note" placeholder="Nothing yet" />
        ) : (
          <BareButton
            type="button"
            className="note-body"
            onClick={() => onOpen(note)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !isOpen || !onAccept) return;
              event.preventDefault();
              onAccept(note);
            }}
          >
            {headline}
          </BareButton>
        )}
        {said && stage !== "draft" && (isOpen || !seat) && <p className="note-more">{said}</p>}
        {data.reply && <p className="note-reply">{data.reply}</p>}
        {isOpen && children}
      </div>
      {actions && <div className="note-actions">{actions}</div>}
    </li>
  );
}

function Place({ note, film, projectId, onOpen }: Pick<NoteRowProps, "note" | "film" | "projectId" | "onOpen">) {
  const { cutId, start } = note.data.target;
  const isHere = film !== undefined && (cutId ?? projectId) === film.id;
  const frame = isHere ? noteFrame(film, note.data.target, projectId) : cutId ? start : undefined;
  const cut = useSelect((store) => store.get("cut", cutId)?.data.name);
  const where = isHere ? null : (cut ?? LIVE);
  return (
    <span
      onClickCapture={(event) => {
        if (event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        onOpen(note);
      }}
    >
      {frame === undefined ? (
        <span className="data">{where ? "" : "Whole film"}</span>
      ) : (
        <Timecode frame={frame} fps={film?.fps ?? 24} href={hrefTo({ note: note.id, cut: cutId, f: frame })} />
      )}
      {where && <a href={hrefTo({ note: note.id, cut: cutId, f: undefined })}> {where}</a>}
    </span>
  );
}

function Who({ note: { data } }: { note: Note }) {
  const seat = seatOf(data);
  if (seat) return <span>{SEATS[seat].title}</span>;
  if (data.source === "guest") return <span>{data.seat ? `${data.seat}, a guest` : "A guest"}</span>;
  if (data.source === "agent") return <span>The crew</span>;
  return null;
}

/** Only what he can't see from where the note stands. */
function State({ stage, isOpen, severity }: { stage: NoteStage; isOpen: boolean; severity: Note["data"]["severity"] }) {
  if (stage === "waiting") return <StatusWord status="Waiting" />;
  if (stage === "working") return <StatusWord status="Working" />;
  if (stage === "failed") return <StatusWord status="Not done" />;
  if (stage === "done") return isOpen ? <StatusWord status="Done" /> : <StatusWord status="Take a look" />;
  if (severity === "high") return <StatusWord status="Big one" />;
  return null;
}
