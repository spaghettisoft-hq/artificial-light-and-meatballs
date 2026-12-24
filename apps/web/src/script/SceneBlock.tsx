import { memo } from "react";
import { useSpot } from "../shell/router";
import { useEntity } from "../store";
import { formatLength } from "../story/length";
import { isLocked } from "../story/read";
import { IconButton } from "../ui";
import { Ellipsis } from "../ui/icons";
import { BeatRow } from "./BeatRow";
import { Field, useShown } from "./Field";
import { useBeatIds, useFps, useSceneFrames } from "./hooks";
import { StatusButton } from "./StatusButton";
import { useScript } from "./ui-state";
import { is } from "../ui/is";

/** A scene on the page: its heading, what we see and hear, and its lines. */
export const SceneBlock = memo(function SceneBlock({ id, number }: { id: string; number: number }) {
  const scene = useEntity("scene", id);
  const beatIds = useBeatIds(id);
  const { projectId, ui } = useScript();
  const frames = useSceneFrames(projectId, id);
  const fps = useFps(projectId);
  const isCurrent = useSpot((at) => at.scene === id);
  const showAction = useShown(id, "action", scene?.data.action);
  const showSound = useShown(id, "sound", scene?.data.sound);
  if (!scene) return null;
  const locked = isLocked(scene);
  return (
    <section
      className="scene"
      {...is("scene", id)}
      style={{ "--lines": beatIds.length }}
      data-scene={id}
      data-current={isCurrent ? "" : undefined}
      data-locked={locked ? "" : undefined}
      aria-label={scene.data.title || `Scene ${number}`}
    >
      <header className="scene-head">
        <span className="scene-number data">{number}</span>
        <h2>
          <Field kind="scene" id={id} field="title" label="Scene heading" placeholder="Where are we?" readOnly={locked} />
        </h2>
        <div className="scene-end">
          <StatusButton scene={scene} quiet />
          <span className="length-or-more">
            <span className="data">{formatLength(frames, fps)}</span>
            <IconButton label="More for this scene" icon={<Ellipsis />} onClick={(event) => ui.openMenu({ kind: "scene", id, anchor: event.currentTarget })} />
          </span>
        </div>
      </header>
      {showAction && <Field kind="scene" id={id} field="action" label="Scene action" placeholder="What we see" readOnly={locked} />}
      {showSound && <Field kind="scene" id={id} field="sound" label="Scene sound" placeholder="What we hear" readOnly={locked} />}
      {beatIds.map((beatId) => (
        <BeatRow key={beatId} id={beatId} locked={locked} />
      ))}
    </section>
  );
});
