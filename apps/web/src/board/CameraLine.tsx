import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { madeWhen } from "../cards/stack";
import { drawingOf, isOldDrawing } from "../production/drawing";
import { suggestShots } from "../production/shots";
import { drawingNews } from "../production/stills";
import { EditableText } from "../shell/EditableText";
import { useSelect, useStore } from "../store";
import { cardWords, isLocked, type Scene, shotsOf } from "../story/read";
import { Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { Camera as CameraIcon } from "../ui/icons";
import { ANGLES, cameraIn, FRAMINGS, withAngle, withFraming } from "./camera";
import { redraw } from "./Draw";
import { AngleGlyph, FramingGlyph } from "./Glyph";

/** How the scene is seen, in one line under its picture. A press changes it, and the new picture is on its way. */
export function CameraLine({ scene, onChosen }: { scene: Scene; /** Does something else with it than drawing it at once. Gets the camera and the steps he took to it. */ onChosen?: (camera: string, changeIds: string[]) => void }) {
  const store = useStore();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [isWanted, setWanted] = useState(false);
  const before = useRef("");
  const shot = useSelect((each) => shotsOf(each, scene)[0]);
  const isTitle = useSelect((each) => cardWords(each, scene) !== undefined);
  const locked = isLocked(scene);
  const text = shot?.data.camera ?? "";
  const latest = useRef(onChosen);
  useLayoutEffect(() => {
    latest.current = onChosen;
  });
  const openedAt = useRef(0);
  const show = () => {
    if (!shot) suggestShots(store, [scene]);
    before.current = text;
    openedAt.current = Date.now();
    setOpen(true);
  };
  const close = useCallback(() => {
    setOpen(false);
    const now = shotsOf(store, scene)[0]?.data.camera ?? "";
    // One picture for all he changed in here, not one for each press.
    if (now === before.current) return;
    // The panel says that it is closed as well, and it is one choice.
    before.current = now;
    if (!latest.current) return setWanted(true);
    store.endBurst();
    const id = shotsOf(store, scene)[0]?.id;
    latest.current(now, store.steps.filter(({ changeId, mine, ops }) => mine && madeWhen(changeId) >= openedAt.current && ops.some((op) => op.id === id)).map(({ changeId }) => changeId));
  }, [store, scene]);
  // One drawing at a time. A camera he picks meanwhile has its turn when that one is there.
  const isDrawing = useSelect((each) => drawingNews(each, scene)?.type === "drawing");
  useEffect(() => {
    if (!isWanted || isDrawing) return;
    setWanted(false);
    const drawing = drawingOf(store, scene);
    // The crew may have drawn it from the new words already.
    if (drawing && !isOldDrawing(store, drawing.shot, drawing.take)) return;
    redraw(store, scene, `How it is seen. It is now: ${shotsOf(store, scene)[0]?.data.camera ?? ""}`);
  }, [isWanted, isDrawing, store, scene]);
  // Words on a black card have no camera.
  if (isTitle) return <span className="card-camera" />;
  return (
    <>
      <BareButton ref={button} type="button" className="card-camera" tabIndex={-1} disabled={locked} aria-haspopup="dialog" aria-expanded={open} aria-label={`Camera: ${text || "not chosen"}`} onClick={show}>
        <CameraIcon />
        <span>{text || "Any camera"}</span>
      </BareButton>
      <Popover open={open} onClose={close} anchor={button} label="Camera" className="camera-panel" gap={4}>
        {shot && <CameraPanel shotId={shot.id} text={text} onDone={close} />}
      </Popover>
    </>
  );
}

function CameraPanel({ shotId, text, onDone }: { shotId: string; text: string; onDone: () => void }) {
  const store = useStore();
  const now = cameraIn(text);
  const set = (camera: string) => store.change("Move the camera", (tx) => tx.patch("shot", shotId, { camera }));
  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.target instanceof HTMLButtonElement) return;
        event.preventDefault();
        onDone();
      }}
    >
      <div role="radiogroup" aria-label="How much is in the picture">
        {FRAMINGS.map(({ id, name }) => (
          <BareButton key={id} type="button" role="radio" aria-checked={now.framing === id} onClick={() => set(withFraming(text, id))}>
            <FramingGlyph framing={id} />
            {name}
          </BareButton>
        ))}
      </div>
      <div role="radiogroup" aria-label="Where the camera is">
        {ANGLES.map(({ id, name }) => (
          <BareButton key={id} type="button" role="radio" aria-checked={now.angle === id} onClick={() => set(withAngle(text, id))}>
            <AngleGlyph angle={id} />
            {name}
          </BareButton>
        ))}
      </div>
      <EditableText kind="shot" id={shotId} field="camera" label="Camera, in words" placeholder="Or say it in words" />
    </div>
  );
}
