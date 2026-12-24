import { useLayoutEffect, useRef } from "react";
import { fly, layoutRect, type Rect, stopFlight, visualRect } from "./flip";

/**
 * Children glide to their new places when a list changes. Give each child `data-arrange="id"`.
 * New children are left alone, so they can arrive their own way. A child that holds a picture can say
 * its shape with `data-picture={16 / 9}`, and then it never stretches.
 */
export function useArrange(root: React.RefObject<HTMLElement | null>, order: string): void {
  const places = useRef(new Map<string, Rect>());
  const placed = useRef<string | null>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    // A list inside this one arranges its own children.
    element.dataset.arranges = "";
    const children = [...element.querySelectorAll<HTMLElement>("[data-arrange]")].filter(
      (child) => child.parentElement?.closest("[data-arranges]") === element,
    );
    if (placed.current !== order) {
      placed.current = order;
      places.current = arrange(element, children, places.current);
    }
    if (typeof ResizeObserver === "undefined") return undefined;
    // After a resize the old places mean nothing. Something may be in flight, so this asks where each one rests.
    const observer = new ResizeObserver(() => {
      const box = layoutRect(element);
      for (const child of children) {
        if (!child.isConnected) continue;
        const rect = layoutRect(child);
        places.current.set(child.dataset.arrange ?? "", { ...rect, left: rect.left - box.left, top: rect.top - box.top });
      }
    });
    observer.observe(element);
    // One that loads late grows into its place, and that is the place to remember.
    for (const child of children) observer.observe(child);
    return () => observer.disconnect();
  }, [root, order]);
}

/** Flies each child from its old place, and returns the new ones. */
function arrange(element: HTMLElement, children: readonly HTMLElement[], old: ReadonlyMap<string, Rect>): Map<string, Rect> {
  const base = visualRect(element);
  const next = new Map<string, Rect>();
  for (const child of children) {
    stopFlight(child);
    const rect = visualRect(child);
    next.set(child.dataset.arrange ?? "", { ...rect, left: rect.left - base.left, top: rect.top - base.top });
  }
  for (const child of children) {
    const was = old.get(child.dataset.arrange ?? "");
    // Something that was hidden has no place to come from.
    if (!was || was.width === 0) continue;
    const picture = Number(child.dataset.picture);
    const from = { ...was, left: was.left + base.left, top: was.top + base.top };
    fly(child, from, { scale: true, ...(picture > 0 && { picture }) });
  }
  return next;
}
