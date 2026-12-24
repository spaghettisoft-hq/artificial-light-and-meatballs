import { useCallback } from "react";

const PREFIX = "alm.scroll.";

/** Opens a place at its top next time, for when something new is waiting there. */
export function forgetScroll(name: string): void {
  try {
    localStorage.removeItem(PREFIX + name);
  } catch {
    // It was not kept either.
  }
}

/** Where a place was left, for a page that finds out its height after it mounts. */
export function keptScroll(name: string): number {
  try {
    return Number(localStorage.getItem(PREFIX + name) ?? 0);
  } catch {
    return 0;
  }
}

/** Says on the element whether it has moved from its top, for what stays in sight above it. Returns the way to stop. */
export function watchTop(element: HTMLElement): () => void {
  const look = () => element.toggleAttribute("data-scrolled", element.scrollTop > 48);
  look();
  element.addEventListener("scroll", look, { passive: true });
  return () => element.removeEventListener("scroll", look);
}

/** Remembers a scroll position by name, across rooms and across launches. */
export function useKeptScroll(name: string): (element: HTMLElement | null) => (() => void) | undefined {
  return useCallback(
    (element) => {
      if (!element) return undefined;
      element.scrollTop = keptScroll(name);
      let timer = 0;
      // Read while the element is on the page. Once it is taken away it reports 0.
      let top: number | null = null;
      const write = () => {
        window.clearTimeout(timer);
        if (top === null) return;
        try {
          localStorage.setItem(PREFIX + name, String(top));
        } catch {
          // Nothing to do. The position is a convenience.
        }
        top = null;
      };
      const note = () => {
        if (!element.isConnected) return;
        top = Math.round(element.scrollTop);
        window.clearTimeout(timer);
        timer = window.setTimeout(write, 150);
      };
      element.addEventListener("scroll", note, { passive: true });
      return () => {
        element.removeEventListener("scroll", note);
        write();
      };
    },
    [name],
  );
}
