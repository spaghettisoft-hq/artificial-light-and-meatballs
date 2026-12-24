import { type PointerEvent, useRef, useState } from "react";
import type { Box } from "../protocol";

type PointerProps = {
  /** The part a note points at, to show it. */
  region: Box | undefined;
  onStart: () => void;
  onPoint: (region: Box) => void;
};

/** Smaller than this is a press that shook, and the press plays or pauses. */
const LEAST_PX = 8;

/** Lies on the picture. Drag to point at a part of it. A press goes through to the film. */
export function Pointer({ region, onStart, onPoint }: PointerProps) {
  const [drawn, setDrawn] = useState<Box>();
  const from = useRef<{ x: number; y: number; box: DOMRect }>(undefined);
  const drew = useRef(false);

  const boxTo = (event: PointerEvent): Box | undefined => {
    if (!from.current) return undefined;
    const { x, y, box } = from.current;
    if (!drew.current && Math.hypot(event.clientX - x, event.clientY - y) < LEAST_PX) return undefined;
    const across = [x, event.clientX].map((at) => clamp((at - box.left) / box.width)).sort((a, b) => a - b);
    const down = [y, event.clientY].map((at) => clamp((at - box.top) / box.height)).sort((a, b) => a - b);
    const [left = 0, right = 0] = across;
    const [top = 0, bottom = 0] = down;
    return { x: left, y: top, w: right - left, h: bottom - top };
  };

  const shown = drawn ?? region;
  return (
    <div
      className="pointer"
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        from.current = { x: event.clientX, y: event.clientY, box: event.currentTarget.getBoundingClientRect() };
        drew.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const next = boxTo(event);
        if (!next) return;
        if (!drew.current) onStart();
        drew.current = true;
        setDrawn(next);
      }}
      onPointerUp={(event) => {
        const next = drew.current ? boxTo(event) : undefined;
        from.current = undefined;
        setDrawn(undefined);
        if (next && next.w > 0.01 && next.h > 0.01) onPoint(next);
      }}
      onPointerCancel={() => {
        from.current = undefined;
        setDrawn(undefined);
      }}
      onClickCapture={(event) => {
        // The click that ends a drag is not a press on the film.
        if (drew.current) event.stopPropagation();
        drew.current = false;
      }}
    >
      {shown && (
        <span
          className="pointer-box"
          style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }}
        />
      )}
    </div>
  );
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
