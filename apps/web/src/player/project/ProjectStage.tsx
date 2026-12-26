import { useLayoutEffect } from "react";
import { roomIn } from "../../shell/rooms";
import { usePlace } from "../../shell/router";
import { useEntity, useSelect } from "../../store";
import { Stage } from "../Stage";
import { useProjectFilm } from "./project-film";
import { useStageSlot } from "./stage-slot";
import { usePlaceInFilm } from "./use-place-in-film";

/** The project's film on the stage, or the cut that the address names in a room that shows cuts. */
export default function ProjectStage({ projectId }: { projectId: string }) {
  const film = useProjectFilm(projectId);
  const { instead, over, dock, onScreening, onGap } = useStageSlot(film);
  const place = usePlace();
  const type = useEntity("project", projectId)?.data.type;
  const showsCuts = place.kind === "project" && type !== undefined && roomIn(type, place.room)?.cuts === true;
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
