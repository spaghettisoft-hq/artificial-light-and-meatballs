import { useEffect, useState } from "react";
import type { ProjectFilm } from "../player";
import { useCommands } from "../shell/commands";
import { useStore } from "../store";
import { KeyHint } from "../ui";
import { BareButton } from "../ui/Button";
import { Answer } from "./Answer";
import type { Note } from "./note-stage";
import { type Proof as Versions, proofOf } from "./find-proof";
import { useProofPlayer } from "./use-review";

type ProofProps = { note: Note; projectFilm: ProjectFilm; onAnswer: (text: string) => void };

/** Before and after, on the stage where he was watching, and a way to say it is not right yet. */
export function Proof({ note, projectFilm, onAnswer }: ProofProps) {
  const store = useStore();
  const [proof, setProof] = useState<Versions | null>(null);
  useEffect(() => {
    let wanted = true;
    proofOf(store, projectFilm, note).then(
      (found) => wanted && setProof(found),
      () => undefined,
    );
    return () => {
      wanted = false;
    };
  }, [store, projectFilm, note]);

  return (
    <div className="proof">
      {proof && <Sides proof={proof} note={note} projectFilm={projectFilm} />}
      <Answer noteId={note.id} onAnswer={onAnswer} />
    </div>
  );
}

function Sides({ proof, note, projectFilm }: Omit<ProofProps, "onAnswer"> & { proof: Versions }) {
  const { side, play } = useProofPlayer(projectFilm, note);
  const show = (which: "before" | "after") => play(which, proof[which]);
  useCommands([
    { id: "proof", title: "Play it before, then after", group: "Review", keys: "b", wins: true, run: () => show(side === "after" ? "before" : "after") },
  ]);
  return (
    // It comes a moment after the note opens, and the row has grown by then.
    <div className="proof-sides" role="group" aria-label="Before and after" ref={showRow}>
      <BareButton type="button" aria-pressed={side === "before"} onClick={() => show("before")}>
        Before
      </BareButton>
      <BareButton type="button" aria-pressed={side === "after"} onClick={() => show("after")}>
        After
      </BareButton>
      <KeyHint keys="b" />
    </div>
  );
}

const showRow = (element: HTMLElement | null): void => element?.closest(".note")?.scrollIntoView({ block: "nearest" });
