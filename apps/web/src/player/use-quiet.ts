import { type RefObject, useEffect, useState } from "react";

const REST_MS = 1800;

/** True when nothing has moved for a while, so controls can step back. Only while `active`. */
export function useQuiet(target: RefObject<HTMLElement | null>, active: boolean): boolean {
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    const element = target.current;
    if (!element || !active) {
      setQuiet(false);
      return undefined;
    }
    let timer = window.setTimeout(() => setQuiet(true), REST_MS);
    let last = { x: -1, y: -1 };
    const stir = (event: PointerEvent): void => {
      // Browsers send a move when the page changes under a still pointer.
      if (event.type === "pointermove" && event.clientX === last.x && event.clientY === last.y) return;
      last = { x: event.clientX, y: event.clientY };
      setQuiet(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setQuiet(true), REST_MS);
    };
    element.addEventListener("pointermove", stir);
    element.addEventListener("pointerdown", stir);
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener("pointermove", stir);
      element.removeEventListener("pointerdown", stir);
    };
  }, [target, active]);
  return quiet;
}
