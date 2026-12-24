import { useEffect, useMemo, useState } from "react";
import type { Box } from "../protocol";
import { Pointer } from "../review/Pointer";
import { crewOf, groupNotes, type Note } from "../review/note-stage";
import { useSelect, useStore } from "../store";
import { notesOn } from "./versions";

export type Noting = {
  projectId: string;
  cutId: string;
  /** He is writing one now. */
  isOn: boolean;
  region: Box | undefined;
  /** Notes on this size that are not over, his own first. */
  notes: readonly Note[];
  open: Note | undefined;
  start: () => void;
  stop: () => void;
  point: (region: Box) => void;
  look: (note: Note | undefined) => void;
};

/** The notes on one picture, and the one he is writing. */
export function useNoting(projectId: string, cutId: string): Noting {
  const store = useStore();
  const [isOn, setOn] = useState(false);
  const [region, setRegion] = useState<Box>();
  const [openId, setOpen] = useState<string>();
  const all = useSelect((each) => notesOn(each, cutId));
  const jobs = useSelect((store) => store.list("job", projectId));
  const notes = useMemo(() => {
    const { log: _over, ...waiting } = groupNotes(all, crewOf(jobs, []), () => 0);
    return Object.values(waiting).flat();
  }, [all, jobs]);
  useEffect(() => {
    setOn(false);
    setRegion(undefined);
    setOpen(undefined);
  }, [cutId]);
  // Somebody may take the picture away while he writes. It stays until he is done, and then he is asked about his words.
  useEffect(() => (isOn ? store.pin(cutId) : undefined), [store, isOn, cutId]);
  return {
    projectId,
    cutId,
    isOn,
    region,
    notes,
    open: notes.find(({ id }) => id === openId),
    start: () => {
      setOn(true);
      setOpen(undefined);
    },
    stop: () => {
      setOn(false);
      setRegion(undefined);
    },
    point: setRegion,
    look: (note) => setOpen(note?.id),
  };
}

/** Lies on the picture while he writes, so he can drag over the part he means. */
export function NoteLayer({ noting: { isOn, region, open, point } }: { noting: Noting }) {
  if (isOn) {
    return (
      // Pointing leaves the caret in the note.
      <div className="note-layer" onMouseDown={(event) => event.preventDefault()}>
        <Pointer region={region} onStart={() => undefined} onPoint={point} />
      </div>
    );
  }
  const shown = open?.data.target.region;
  if (!shown) return null;
  return <span className="pointer-box note-spot" style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }} />;
}
