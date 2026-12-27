import { useRef } from "react";
import { BeatRow } from "../script/BeatRow";
import { Field } from "../script/Field";
import { useArrival, useBeatIds, useEditHere, useFps, useSceneFrames } from "../script/hooks";
import { closeScene, openScene, type Opened } from "../script/open";
import { StatusButton } from "../script/StatusButton";
import { useScript } from "../script/ui-state";
import { useCommands } from "../shell/commands";
import { useKeptScroll } from "../shell/scroll";
import { useSelect, useStore } from "../store";
import { formatLength } from "../story/length";
import { isLocked, type Scene } from "../story/read";
import { IconButton } from "../ui";
import { ArrowLeft, Camera, ChevronLeft, ChevronRight, Ellipsis, History as HistoryIcon } from "../ui/icons";
import { canDirect, directScene } from "./direct";
import { History } from "./History";
import { isIn3d } from "./previs";
import { PreShootQa } from "./PreShootQa";
import { PrevisPanel } from "./PrevisPanel";
import { SayIt } from "./SayIt";
import { SafeZoneButton } from "./SafeZoneOverlay";
import { is } from "../ui/is";

type ScenePanelProps = { scene: Scene; ids: readonly string[]; what: Opened };

/** One scene beside the stage, with room for all of its words. */
export function ScenePanel({ scene, ids, what }: ScenePanelProps) {
  const { id } = scene;
  const { projectId, ui } = useScript();
  const store = useStore();
  const beatIds = useBeatIds(id);
  const frames = useSceneFrames(projectId, id);
  const fps = useFps(projectId);
  const panel = useRef<HTMLElement>(null);
  const scroll = useKeptScroll(`${projectId}/scene`);
  const at = ids.indexOf(id);
  const locked = isLocked(scene);
  const step = (by: number) => {
    const next = ids[at + by];
    if (next) openScene(next, what);
  };
  const isPast = what === "history";
  const hasCamera = useSelect((each) => canDirect(each, scene));
  const direct = () => directScene(store, scene);
  const edit = useEditHere(panel);
  useArrival(panel);
  useCommands([
    { id: "close-scene", title: "Back to the wall", group: "Scenes", keys: "escape", run: closeScene },
    { id: "scene-before", title: "Scene before", group: "Scenes", keys: ["[", "arrowup"], wins: true, run: () => step(-1) },
    { id: "scene-after", title: "Scene after", group: "Scenes", keys: ["]", "arrowdown"], wins: true, run: () => step(1) },
    { id: "edit-here", title: "Edit the words", group: "Scenes", keys: ["e", "enter"], run: edit },
    ...(hasCamera ? [{ id: "direct", title: "Direct the camera", group: "Scenes", keys: "d", words: "move framing start end gesture pause", wins: true, run: direct }] : []),
  ]);

  return (
    <article className="scene-panel" {...is("scene", id)} ref={panel} aria-label={scene.data.title || `Scene ${at + 1}`} data-script="card" data-scene={id} data-locked={locked ? "" : undefined}>
      <header className="panel-bar">
        <IconButton label="Back to the wall" keys="escape" icon={<ArrowLeft />} onClick={closeScene} />
        <IconButton label="Scene before" keys="[" icon={<ChevronLeft />} disabled={at <= 0} onClick={() => step(-1)} />
        <span className="data">
          {at + 1} of {ids.length}
        </span>
        <IconButton label="Scene after" keys="]" icon={<ChevronRight />} disabled={at >= ids.length - 1} onClick={() => step(1)} />
        <span className="panel-end">
          <SafeZoneButton projectId={projectId} />
          {hasCamera && <IconButton label="Direct camera" keys="d" icon={<Camera />} onClick={direct} />}
          <IconButton label="History" keys="h" icon={<HistoryIcon />} pressed={isPast} onClick={() => openScene(id, isPast ? "scene" : "history")} />
          <IconButton label="More for this scene" icon={<Ellipsis />} onClick={(event) => ui.openMenu({ kind: "scene", id, anchor: event.currentTarget })} />
        </span>
      </header>
      <div className="panel-scroll room-scroll" ref={scroll}>
        <h2 className="panel-title">
          <Field kind="scene" id={id} field="title" label="Scene heading" placeholder="Untitled scene" readOnly={locked} />
        </h2>
        <p className="panel-facts">
          <StatusButton scene={scene} />
          <span className="data">{formatLength(frames, fps)}</span>
        </p>
        {isPast ? (
          <History key={id} scene={scene} />
        ) : (
          <>
            {(hasCamera || isIn3d(scene)) && <PrevisPanel key={id} scene={scene} />}
            <PreShootQa scene={scene} />
            <Field kind="scene" id={id} field="action" label="Scene action" placeholder="What we see" readOnly={locked} />
            <Field kind="scene" id={id} field="sound" label="Scene sound" placeholder="What we hear" readOnly={locked} />
            {beatIds.map((beatId) => (
              <BeatRow key={beatId} id={beatId} locked={locked} />
            ))}
            {!locked && <SayIt key={`${id}/say`} projectId={projectId} beatIds={beatIds} />}
          </>
        )}
      </div>
    </article>
  );
}
