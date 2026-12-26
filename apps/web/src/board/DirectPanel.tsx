import { useEffect } from "react";
import type { ProjectFilm } from "../player";
import { Director } from "../production/Director";
import { coveredBeats, frameOf, shotName } from "../production/read";
import { canRedraw, drawingNews } from "../production/stills";
import { here, moveTo, useSpot } from "../shell/router";
import { useSelect, useStore } from "../store";
import { isLocked, type Scene, type Shot } from "../story/read";
import { Button, SegmentedControl } from "../ui";
import { shotsToDirect } from "./direct";
import { redraw } from "./Draw";
import { SafeZoneButton } from "./SafeZoneOverlay";

type DirectPanelProps = { film: ProjectFilm; scene: Scene; shot: Shot };

/** The Director of Produce, beside the stage of Rough Cut. What it changes is the film, so it is there in Produce too. */
export function DirectPanel({ film, scene, shot }: DirectPanelProps) {
  const store = useStore();
  const { player, projectId } = film;
  const beatId = useSpot((at) => at.beat);
  const shots = useSelect((each) => shotsToDirect(each, scene));
  const canDraw = useSelect((each) => !isLocked(scene) && !frameOf(each, shot) && drawingNews(each, scene)?.type !== "drawing" && canRedraw(each, scene));
  const isDrawing = useSelect((each) => !frameOf(each, shot) && drawingNews(each, scene)?.type === "drawing");
  // The two frames lie on a picture that stands still.
  useEffect(() => player.pause(), [player]);
  useEffect(
    () => () => {
      const place = here();
      // Produce opens on the shot in the address. Whoever closed this here is done with it.
      if (place.kind === "project" && place.room === "rough-cut" && place.at.open !== "direct" && place.at.shot) moveTo({ shot: undefined });
    },
    [],
  );
  const show = (next: Shot | undefined) => next && moveTo({ scene: scene.id, shot: next.id, beat: coveredBeats(store, next)[0]?.id });
  // The film may have played on into another scene.
  const done = () => moveTo({ open: "scene", shot: undefined, ...(sceneNow() !== scene.id && { scene: scene.id, beat: undefined }) });
  return (
    <div className="direct-panel room-scroll" data-scene={scene.id}>
      <div className="panel-bar">
        {shots.length > 1 && <SegmentedControl label="Shot" value={shot.id} options={shots.map((each) => ({ value: each.id, label: shotName(store, each) }))} onChange={(id) => show(shots.find((each) => each.id === id))} />}
        <span className="panel-end">
          <SafeZoneButton projectId={projectId} />
        </span>
      </div>
      <Director key={shot.id} film={film} shot={shot} name={shotName(store, shot)} beatId={beatId} onBeat={(beat) => moveTo({ scene: scene.id, beat })} onDone={done} backLabel="Back to the scene" />
      {(canDraw || isDrawing) && (
        <p className="direct-none" role="status">
          {isDrawing ? "Its picture is being drawn. Then the camera can move over it." : "There is no picture to move the camera over yet."}
          {canDraw && <Button look="quiet" onClick={() => redraw(store, scene)}>Draw it</Button>}
        </p>
      )}
    </div>
  );
}

const sceneNow = (): string | undefined => {
  const place = here();
  return place.kind === "project" ? place.at.scene : undefined;
};
