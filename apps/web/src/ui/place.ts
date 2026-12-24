export type Side = "top" | "bottom" | "right" | "left";
export type Align = "start" | "center" | "end";
export type Placement = { side?: Side; align?: Align; gap?: number };

const MARGIN = 8;

/** Puts a floating element beside its anchor, flipped and shifted to stay on screen. */
export function place(anchor: DOMRect, floating: HTMLElement, placement: Placement = {}): void {
  const { side = "bottom", align = "start", gap = 6 } = placement;
  const width = floating.offsetWidth;
  const height = floating.offsetHeight;
  const { innerWidth, visualViewport } = window;
  // What the on-screen keyboard leaves. The page does not count it.
  const innerHeight = visualViewport ? visualViewport.offsetTop + visualViewport.height : window.innerHeight;

  const room: Record<Side, boolean> = {
    top: anchor.top - gap - height >= MARGIN,
    bottom: anchor.bottom + gap + height <= innerHeight - MARGIN,
    left: anchor.left - gap - width >= MARGIN,
    right: anchor.right + gap + width <= innerWidth - MARGIN,
  };
  const opposite: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };
  const chosen = room[side] || !room[opposite[side]] ? side : opposite[side];
  const vertical = chosen === "top" || chosen === "bottom";

  const along = (start: number, end: number, size: number) =>
    align === "start" ? start : align === "end" ? end - size : (start + end - size) / 2;
  const clamp = (value: number, size: number, limit: number) =>
    Math.max(MARGIN, Math.min(value, limit - size - MARGIN));

  const left = vertical
    ? along(anchor.left, anchor.right, width)
    : chosen === "left"
      ? anchor.left - gap - width
      : anchor.right + gap;
  const top = vertical
    ? chosen === "top"
      ? anchor.top - gap - height
      : anchor.bottom + gap
    : along(anchor.top, anchor.bottom, height);

  const x = clamp(left, width, innerWidth);
  const y = clamp(top, height, innerHeight);
  floating.style.left = `${Math.round(x)}px`;
  floating.style.top = `${Math.round(y)}px`;
  // Popups grow out of the control that opened them.
  const originX = Math.max(0, Math.min(width, anchor.left + anchor.width / 2 - x));
  const originY = Math.max(0, Math.min(height, anchor.top + anchor.height / 2 - y));
  floating.style.transformOrigin = `${originX}px ${originY}px`;
}
