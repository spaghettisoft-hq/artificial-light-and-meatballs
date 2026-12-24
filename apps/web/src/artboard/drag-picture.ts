import type { PointerEvent as ReactPointerEvent } from "react";
import type { Spot } from "./LiveCard";

const DRAG_FROM = 4;

type Crop = {
  focus: Spot;
  /** Width of the picture over the width of the frame, both as they are on screen. The same for height. */
  spare: { x: number; y: number };
  onMove: (focus: Spot, done: boolean) => void;
  onClick?: () => void;
};

/** Pulls a picture around inside its frame. A press that goes nowhere is a click. */
export function dragPicture(down: ReactPointerEvent<HTMLElement>, { focus, spare, onMove, onClick }: Crop): void {
  if (down.button !== 0) return;
  const { width, height } = down.currentTarget.getBoundingClientRect();
  let now: Spot | undefined;
  const move = (event: PointerEvent) => {
    const [dx, dy] = [event.clientX - down.clientX, event.clientY - down.clientY];
    if (!now && Math.hypot(dx, dy) < DRAG_FROM) return;
    // Pulling the picture right shows more of its left side.
    const along = (at: number, by: number, size: number, times: number) => (times > 1.01 ? Math.min(100, Math.max(0, at - (by / (size * (times - 1))) * 100)) : at);
    now = { x: along(focus.x, dx, width, spare.x), y: along(focus.y, dy, height, spare.y) };
    onMove(now, false);
  };
  const stop = (event: Event) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
    if (now) onMove(now, true);
    else if (event.type === "pointerup") onClick?.();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

/** How much larger than its frame a picture is when it covers it. */
export function spareOf(picture: number, frame: number): Spot {
  return picture > frame ? { x: picture / frame, y: 1 } : { x: 1, y: frame / picture };
}
