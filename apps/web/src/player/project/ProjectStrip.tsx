import { useMemo } from "react";
import { type Film, noteFrame } from "../../film";
import type { EntityOf } from "../../protocol";
import { moveTo } from "../../shell/router";
import { useSelect } from "../../store";
import { Strip, type StripMarker } from "../strip/Strip";
import { usePlayerState } from "../use-player";
import { useProjectFilm } from "./project-film";
import { useStageSlot } from "./stage-slot";

/** The project's whole film under the stage, with its notes pinned to their frames. */
export default function ProjectStrip({ projectId }: { projectId: string }) {
  const projectFilm = useProjectFilm(projectId);
  const { player, setGap, setLength } = projectFilm;
  const { onMarker, marked, bands, onGap, tool } = useStageSlot(projectFilm);
  const { film } = usePlayerState(player);
  const notes = useSelect((store) => store.list("note", projectId));
  const markers = useMemo(() => (film ? notes.flatMap((note) => pin(note, film, projectId)) : []), [notes, film, projectId]);
  return (
    <Strip
      player={player}
      markers={markers}
      onGap={onGap ?? setGap}
      // A film with pauses of its own has no script to fit a line to.
      {...(!onGap && { onLength: setLength })}
      tool={tool}
      onMarker={onMarker ?? (({ id }) => moveTo({ note: id }))}
      {...(marked && { marked })}
      {...(bands && { bands })}
    />
  );
}

/** A note that is over, or that he has seen done, leaves the strip. */
function pin({ id, data }: EntityOf<"note">, film: Film, projectId: string): StripMarker[] {
  if (data.state === "superseded" || data.state === "seen") return [];
  const frame = noteFrame(film, data.target, projectId);
  if (frame === undefined) return [];
  const isUnread = data.source === "panel" && data.state === "draft";
  return [{ id, frame, label: data.body.split("\n")[0] ?? "", quiet: isUnread, done: data.state === "done" }];
}
