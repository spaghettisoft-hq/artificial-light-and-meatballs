import "./ink.css";
import { type PointerEvent, useRef } from "react";
import { newId } from "../protocol";
import { clock, type Mark, type Point } from "./note";
import { lineOf, shapeOf, thin, UNITS } from "./stroke";

type InkProps = {
  marks: readonly Mark[];
  /** The picture's width over its height. */
  ratio: number;
  /** Without it the marks are only shown. Runs with every move of the pen, each time with more of the same mark, so that none is lost half drawn. */
  onDraw?: ((mark: Mark) => void) | undefined;
  /** A press that didn't draw, such as for playing the scene. */
  onPress?: () => void;
};

/** Smaller than this is a press that shook. */
const LEAST_PX = 6;

/** Lies on a picture, and he draws on it. There is no tool to pick: he drags, with a mouse, a pen or a finger. */
export function Ink({ marks, ratio, onDraw, onPress }: InkProps) {
  const stroke = useRef<{ id: string; pointer: number; at: number; from: Point; box: DOMRect; points: Point[]; isDrawing: boolean }>(undefined);

  const keep = () => {
    const { current } = stroke;
    if (!current?.isDrawing) return;
    const points = thin(current.points);
    onDraw?.({ id: current.id, at: current.at, points, ...shapeOf(current.points, ratio) });
  };
  /** Whether this is the finger he began with. The side of his hand comes down too. */
  const isHis = (event: PointerEvent): boolean => stroke.current?.pointer === event.pointerId;
  const follow = (event: PointerEvent) => {
    const { current } = stroke;
    if (!current || !isHis(event)) return;
    // Between two frames a pen says more than the last place it was.
    const native = event.nativeEvent;
    const all = native.getCoalescedEvents?.() ?? [];
    for (const { clientX, clientY } of all.length > 0 ? all : [native]) current.points.push([within((clientX - current.box.left) / current.box.width), within((clientY - current.box.top) / current.box.height)]);
    current.isDrawing ||= Math.hypot(event.clientX - current.from[0], event.clientY - current.from[1]) >= LEAST_PX;
    keep();
  };
  const finish = () => {
    const { current } = stroke;
    keep();
    stroke.current = undefined;
    if (current && !current.isDrawing) onPress?.();
  };

  return (
    <div
      className="ink"
      data-shown={onDraw ? undefined : ""}
      onPointerDown={(event) => {
        if (!onDraw || event.button !== 0 || !event.isPrimary || stroke.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        stroke.current = { id: newId(), pointer: event.pointerId, at: clock(event.timeStamp), from: [event.clientX, event.clientY], box: event.currentTarget.getBoundingClientRect(), points: [], isDrawing: false };
        follow(event);
      }}
      onPointerMove={follow}
      onPointerUp={(event) => {
        if (!isHis(event)) return;
        follow(event);
        finish();
      }}
      // The phone took the finger for something else. What is drawn stays.
      onPointerCancel={(event) => {
        if (!isHis(event)) return;
        keep();
        stroke.current = undefined;
      }}
    >
      <svg viewBox={`0 0 ${UNITS} ${UNITS / ratio}`} aria-hidden="true">
        {marks.map((mark, index) => (
          <Drawn key={mark.id} mark={mark} ratio={ratio} number={index + 1} />
        ))}
      </svg>
    </div>
  );
}

const within = (part: number): number => Math.min(1, Math.max(0, part));

/** His own line, with a number at its start. */
function Drawn({ mark, ratio, number }: { mark: Mark; ratio: number; number: number }) {
  const line = lineOf(mark, ratio);
  if (!line) return null;
  const { path, at: [x, y] } = line;
  return (
    <g data-mark={number} data-shape={mark.shape}>
      <path className="ink-edge" d={path} />
      <path className="ink-line" d={path} />
      <circle cx={x} cy={y} r="13" />
      <text x={x} y={y} dy="0.36em">{number}</text>
    </g>
  );
}
