import { useCallback } from "react";
import { fly, type Rect, visualRect } from "./flip";

/** How long a departed element's place is remembered. Covers a lazily loaded room. */
const MEMORY_MS = 700;

const departed = new Map<string, { rect: Rect; at: number }>();

/** Records a place by hand, for something that turns into a shared element, such as typed text. */
export function leaveFrom(id: string, rect: Rect): void {
  const now = performance.now();
  for (const [each, { at }] of departed) if (now - at > MEMORY_MS) departed.delete(each);
  departed.set(id, { rect, at: now });
}

/** Plays an element out of the place something else just left. False when nothing did. */
export function arriveAt(element: HTMLElement, id: string, picture?: number, inside?: HTMLElement | null): boolean {
  const last = departed.get(id);
  departed.delete(id);
  if (!last || performance.now() - last.at >= MEMORY_MS) return false;
  element.style.zIndex = "5";
  const flight = fly(element, last.rect, { spring: "settle", scale: true, ...(picture && { picture }), ...(inside && { inside }) });
  const land = () => element.style.removeProperty("z-index");
  if (flight) flight.finished.then(land, land);
  else land();
  return true;
}

/**
 * Continuity between screens. Give the same id to the storyboard card and to the stage, and the
 * one that appears grows out of the place where the other one was.
 *
 *   <div ref={useShared(`frame:${sceneId}`, 16 / 9)} />
 *
 * `picture` is the shape of the picture inside, so black around it on one side does no harm.
 */
export function useShared(id: string | null, picture?: number): (element: HTMLElement | null) => (() => void) | undefined {
  return useCallback(
    (element) => {
      if (!element || id === null) return undefined;
      arriveAt(element, id, picture);
      return () => {
        leaveFrom(id, visualRect(element));
      };
    },
    [id, picture],
  );
}
