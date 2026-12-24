import { useLayoutEffect } from "react";
import { rooms } from "../../shell/rooms";
import { usePlace } from "../../shell/router";
import { useSelect } from "../../store";
import { Stage } from "../Stage";
import { useProjectFilm } from "./project-film";
import { useStageSlot } from "./stage-slot";
import { usePlaceInFilm } from "./use-place-in-film";

/** The project's film on the stage, or the cut that the address names in a room that shows cuts. */
export default function ProjectStage({ projectId }: { projectId: string }) {
  const film = useProjectFilm(projectId);
  const { instead, over, dock, onScreening, onGap } = useStageSlot(film);
  const place = usePlace();
  const showsCuts = place.kind === "project" && rooms.some((room) => room.id === place.room && room.cuts);
  const cutId = showsCuts ? place.at.cut : undefined;
  // Before the playhead is placed, because the address counts frames in the cut.
  useLayoutEffect(() => film.show(cutId), [film, cutId]);
  usePlaceInFilm(film.player, useSelect((store) => store.hasProject(projectId)));
  if (instead) return instead;
  return (
    <div className="alm-stage-fill">
      <Stage
        player={film.player}
        over={over}
        dock={dock}
        actions={{ onGap: onGap ?? film.setGap, ...(onScreening && { onScreening }) }}
      />
    </div>
  );
}
