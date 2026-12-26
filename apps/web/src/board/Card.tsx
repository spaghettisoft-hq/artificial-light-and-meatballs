import { memo, useEffect, useRef, useState } from "react";
import { WaitsFor } from "../casting/WaitsFor";
import { BeatRow } from "../script/BeatRow";
import { Field } from "../script/Field";
import { useBeatIds, useFps, useSceneFrames } from "../script/hooks";
import { StatusButton } from "../script/StatusButton";
import { useScript } from "../script/ui-state";
import { useSpot } from "../shell/router";
import { drawingOf, isOldDrawing, leftOutOf } from "../production/drawing";
import { canRedraw, drawingNews } from "../production/stills";
import { same, useEntity, useSelect, useStore } from "../store";
import { formatLength } from "../story/length";
import { isLocked } from "../story/read";
import { Button, IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, Ellipsis } from "../ui/icons";
import { Before } from "./Before";
import { CameraLine } from "./CameraLine";
import { redraw } from "./Draw";
import { Frame, KeepSound } from "./Frame";
import { PrevisFrame } from "./PrevisFrame";
import { behindIn, fixBehind } from "./qa";
import { visualFor } from "./visual-mode";
import { Tune } from "./Tune";
import { type Selection, useIsSelected } from "./selection";
import { useDrift } from "./use-drift";
import { WaysMark } from "./WaysMark";
import { does, is } from "../ui/is";

/** What a card shows of its scene, in each way there is to show it. */
const VISUALS = { keyframe: Frame, "previs-3d": PrevisFrame };

type CardProps = {
  id: string;
  number: number;
  selection: Selection;
  /** Lying down, a card is as tall as its words, so they have to be there. */
  isWhole: boolean;
  onOpen: (id: string, event: React.MouseEvent) => void;
};

/**
 * One scene: its picture, its heading and its words. The wall and the outline are this same card,
 * so moving between them only moves things.
 */
export const Card = memo(function Card({ id, number, selection, isWhole, onOpen }: CardProps) {
  const scene = useEntity("scene", id);
  const { projectId, ui } = useScript();
  const frames = useSceneFrames(projectId, id);
  const fps = useFps(projectId);
  const isCurrent = useSpot((at) => at.scene === id);
  const isSelected = useIsSelected(selection, id);
  if (!scene) return null;
  const locked = isLocked(scene);
  const name = scene.data.title || `Scene ${number}`;
  const Visual = visualFor(VISUALS, scene.data.previs?.mode);
  return (
    <article className="card" {...is("scene", id)} aria-label={name} data-current={isCurrent ? "" : undefined} data-selected={isSelected ? "" : undefined} data-locked={locked ? "" : undefined}>
      <BareButton type="button" className="card-frame" {...is("drawing", id)} {...does(`Opens scene ${number} on the stage`)} tabIndex={-1} aria-label={`Open ${name}`} data-drag-handle="" data-frame={id} data-arrange={id} data-picture={16 / 9} onClick={(event) => onOpen(id, event)}>
        <Visual scene={scene} number={number} />
      </BareButton>
      <KeepSound scene={scene} />
      <WaitsFor scene={scene} />
      <Before scene={scene} />
      <header className="card-head">
        <BareButton type="button" role="checkbox" aria-checked={isSelected} aria-label={`Choose ${name}`} tabIndex={-1} className="card-number data" onClick={(event) => (event.shiftKey ? onOpen(id, event) : selection.toggle(id))}>
          <span>{number}</span>
          <Check />
        </BareButton>
        <h2>
          <Field kind="scene" id={id} field="title" label="Scene heading" placeholder="Untitled scene" readOnly={locked} />
        </h2>
        <WaysMark scene={scene} name={name} />
        <StatusButton scene={scene} />
        <span className="length-or-more">
          <span className="data">{formatLength(frames, fps)}</span>
          <IconButton label="More for this scene" icon={<Ellipsis />} tabIndex={-1} onClick={(event) => ui.openMenu({ kind: "scene", id, anchor: event.currentTarget })} />
        </span>
      </header>
      <CameraLine scene={scene} />
      <CardWords id={id} locked={locked} isNeeded={isWhole || isCurrent} />
      <Tune scene={scene} name={name} />
    </article>
  );
});

/** How far off screen a card gets its words, so scrolling never finds one without them. */
const NEAR = "800px 0px";

/**
 * True once an element is near the screen, and from then on. The words of a hundred cards take longer
 * than everything else on the wall, and most of them are out of sight when it opens.
 */
function useNear(element: React.RefObject<HTMLElement | null>, isNeeded: boolean): boolean {
  const [isNear, setNear] = useState(typeof IntersectionObserver === "undefined");
  const isDone = isNear || isNeeded;
  useEffect(() => {
    if (isDone) setNear(true);
    const { current } = element;
    if (isDone || !current) return undefined;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && setNear(true), { root: current.closest(".room-scroll"), rootMargin: NEAR });
    observer.observe(current);
    return () => observer.disconnect();
  }, [element, isDone]);
  return isDone;
}

type CardWordsProps = { id: string; locked: boolean; isNeeded: boolean };

/** Clipped until he works in it. Then the rest unrolls over what is below, and nothing else moves. */
function CardWords({ id, locked, isNeeded }: CardWordsProps) {
  const box = useRef<HTMLDivElement>(null);
  const isNear = useNear(box, isNeeded);
  return (
    <div className="card-words" ref={box}>
      {isNear && <CardSheet id={id} locked={locked} />}
    </div>
  );
}

function CardSheet({ id, locked }: { id: string; locked: boolean }) {
  const beatIds = useBeatIds(id);
  const warning = useDrift(id);
  const store = useStore();
  const scene = useEntity("scene", id);
  const isOld = useSelect((each) => {
    const drawing = !locked && scene && drawingOf(each, scene);
    // With the next one on its way, there is nothing left to tell him.
    return drawing && scene && drawingNews(each, scene)?.type !== "drawing" ? isOldDrawing(each, drawing.shot, drawing.take) : false;
  });
  const leftOut = useSelect((each) => {
    const drawing = !locked && scene && drawingOf(each, scene);
    return drawing ? leftOutOf(drawing.take.data.recipe).map((name) => `“${name}”`).join(" and ") : "";
  });
  const behind = useSelect((each) => (scene && !locked ? behindIn(each, scene) : undefined), same);
  const canDraw = useSelect((each) => scene !== undefined && canRedraw(each, scene));
  return (
    <div className="card-sheet">
      {behind && scene && (
        <p className="card-warning card-old">
          {behind.words}
          <Button look="quiet" disabled={behind.isBusy} onClick={() => fixBehind(store, scene)}>{behind.label}</Button>
        </p>
      )}
      {isOld && !behind && scene && (
        <p className="card-warning card-old">
          Drawn before you changed this scene.
          {canDraw && <Button look="quiet" onClick={() => redraw(store, scene)}>Draw it again</Button>}
        </p>
      )}
      {leftOut && !isOld && <p className="card-warning">Drawn without the picture of {leftOut}, which is blocked</p>}
      {warning && <p className="card-warning">Changed in {warning} after you approved it</p>}
      {beatIds.map((beatId) => (
        <BeatRow key={beatId} id={beatId} locked={locked} />
      ))}
      <Field kind="scene" id={id} field="action" label="Scene action" placeholder="What we see" readOnly={locked} />
      <Field kind="scene" id={id} field="sound" label="Scene sound" placeholder="What we hear" readOnly={locked} />
    </div>
  );
}
