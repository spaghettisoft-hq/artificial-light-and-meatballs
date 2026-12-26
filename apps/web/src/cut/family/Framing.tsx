import { type KeyboardEvent, type PointerEvent, useRef, useState, useSyncExternalStore } from "react";
import type { Focus } from "../../film";
import type { Section } from "../../protocol";
import { useSelect } from "../../store";
import type { Desk } from "../desk";
import { restyle } from "../edit/moves";
import { shotAt } from "../edit/shots";
import { framingLesson } from "../shot/first-time";

type Shown = Exclude<Section, { type: "card" }>;

/** Smaller than this is a press that shook, and the press plays or pauses. */
const LEAST_PX = 6;
/** How far an arrow key goes, and with Shift. */
const STEP = 0.02;
const LARGE_STEP = 0.1;
/** A picture this close to the frame's own shape has nothing to choose. */
const SAME_SHAPE = 0.02;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** The shot on screen when its picture has another shape than the frame, and by how much. */
function useFramed(desk: Desk): { section: Shown; spare: number } | null {
  const section = useSyncExternalStore(
    (notify) => {
      const stops = [desk.player.onFrame(notify), desk.subscribe(notify)];
      return () => stops.forEach((stop) => stop());
    },
    () => {
      const now = desk.edit && shotAt(desk.edit, desk.player.frame)?.section;
      return now && now.type !== "card" && !(now.type === "clip" && now.fit === "contain") ? now : undefined;
    },
  );
  const asset = useSelect((store) => store.get("asset", section?.assetId)?.data);
  const format = desk.cut?.data.format;
  if (!section || !asset?.width || !asset.height || !format) return null;
  const spare = asset.width / asset.height / (format.width / format.height);
  if (Math.abs(spare - 1) < SAME_SHAPE) return null;
  return { section, spare };
}

/** Said until he has done it once, and only where there is something to choose. */
export function FramingHint({ desk }: { desk: Desk }) {
  const isKnown = framingLesson.useKnows();
  const canFrame = useFramed(desk) !== null;
  return canFrame && !isKnown && <p className="framing-hint">Drag the picture to choose what stays in the frame. It can play meanwhile.</p>;
}

/** Drag the picture to choose what stays in a frame of another shape. It keeps playing under his hand. */
export function Framing({ desk }: { desk: Desk }) {
  const framed = useFramed(desk);
  return framed && <Window key={framed.section.id} desk={desk} {...framed} />;
}

/** `spare` is how many frames wide the picture is, or below 1, how much of the frame it is too tall for. */
function Window({ desk, section, spare }: { desk: Desk; section: Shown; spare: number }) {
  const [isHeld, setHeld] = useState(false);
  const from = useRef<{ x: number; y: number; focus: Focus; width: number; height: number }>(undefined);
  const moved = useRef(false);
  const focus = section.focus ?? { x: 0.5, y: 0.5 };

  const frame = (next: Focus) => desk.nudge("Frame a shot", (edit) => restyle(edit, section.id, (each) => (each.type === "card" ? each : { ...each, focus: next })));
  const drag = (event: PointerEvent) => {
    const start = from.current;
    if (!start) return;
    const [dx, dy] = [event.clientX - start.x, event.clientY - start.y];
    if (!moved.current && Math.hypot(dx, dy) < LEAST_PX) return;
    moved.current = true;
    framingLesson.learned();
    setHeld(true);
    // The picture goes with the finger, so what is in view goes the other way.
    if (spare > 1) frame({ x: clamp(start.focus.x - dx / (start.width * (spare - 1))), y: start.focus.y });
    else frame({ x: start.focus.x, y: clamp(start.focus.y - dy / (start.height * (1 / spare - 1))) });
  };
  const stop = (event: PointerEvent<HTMLElement>) => {
    from.current = undefined;
    setHeld(false);
    // The arrow keys are for the film again. Whoever walks here with the keyboard keeps them.
    event.currentTarget.blur();
  };
  const step = (event: KeyboardEvent) => {
    const at = spare > 1 ? focus.x : focus.y;
    const by = event.shiftKey ? LARGE_STEP : STEP;
    // Up and down follow the picture when there is more of it above and below.
    const [more, less] = spare > 1 ? ["ArrowUp", "ArrowDown"] : ["ArrowDown", "ArrowUp"];
    const wanted = { ArrowRight: at + by, ArrowLeft: at - by, [more]: at + by, [less]: at - by, Home: 0, End: 1 }[event.key];
    if (wanted === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    framingLesson.learned();
    const next = Math.round(clamp(wanted) * 100) / 100;
    frame(spare > 1 ? { x: next, y: focus.y } : { x: focus.x, y: next });
  };
  return (
    <div
      className="reframe"
      data-held={isHeld ? "" : undefined}
      data-tall={spare < 1 ? "" : undefined}
      role="slider"
      tabIndex={0}
      aria-label="What stays in the frame"
      aria-orientation={spare > 1 ? "horizontal" : "vertical"}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round((spare > 1 ? focus.x : focus.y) * 100)}
      onKeyDown={step}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        const { width, height } = event.currentTarget.getBoundingClientRect();
        from.current = { x: event.clientX, y: event.clientY, focus, width, height };
        moved.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={drag}
      onPointerUp={stop}
      onPointerCancel={stop}
      onClickCapture={(event) => {
        // The click that ends a drag is not a press on the film.
        if (moved.current) event.stopPropagation();
        moved.current = false;
      }}
    >
      <span style={{ "--at": spare > 1 ? focus.x : focus.y }} />
    </div>
  );
}
