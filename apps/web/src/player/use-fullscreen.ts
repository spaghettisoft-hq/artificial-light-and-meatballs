import { type RefObject, useCallback, useEffect, useState } from "react";

/** How long to wait for the browser before filling the window ourselves. */
const PATIENCE_MS = 400;

/**
 * Real full screen where there is one. An iPhone and some app windows refuse it, so
 * there the element fills the window instead. The caller styles both the same way.
 */
export function useFullscreen(target: RefObject<HTMLElement | null>): [boolean, () => void] {
  const [full, setFull] = useState(false);

  useEffect(() => {
    const changed = (): void => {
      if (!document.fullscreenElement) setFull(false);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) setFull(false);
    };
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  const toggle = useCallback(() => {
    const element = target.current;
    if (!element) return;
    // The button has done its job. Left with the focus, it would take the next Space.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (full) {
      setFull(false);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      return;
    }
    const ask = element.requestFullscreen?.({ navigationUI: "hide" });
    const patience = new Promise((done) => setTimeout(done, PATIENCE_MS));
    void Promise.race([Promise.resolve(ask).catch(() => undefined), patience]).then(() => setFull(true));
  }, [target, full]);

  return [full, toggle];
}
