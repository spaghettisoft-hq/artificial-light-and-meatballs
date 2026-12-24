import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

/** The end of a page may be a few pixels off after a zoom. */
const NEARLY = 8;

/**
 * Whoever sees the end of his words goes on seeing it when what lies under them grows, such as a line that
 * the studio's first answer brings. Somebody who reads further up stays where he is. It answers with a way to
 * the end, for words that were just put there.
 */
export function useEndInSight(part: RefObject<HTMLElement | null>, isThere = true): () => void {
  /** The browser tells about a scroll a frame later, and by then the page may have grown. */
  const isAtEnd = useRef(false);
  useLayoutEffect(() => {
    const element = part.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    let height = element.clientHeight;
    const look = () => {
      const { scrollTop, clientHeight, scrollHeight } = element;
      // The word about a scroll from before it grew. What is under the words moved, and not he.
      if (clientHeight !== height) return;
      isAtEnd.current = scrollHeight > clientHeight && scrollTop + clientHeight >= scrollHeight - NEARLY;
    };
    const observer = new ResizeObserver(() => {
      if (isAtEnd.current) element.scrollTop = element.scrollHeight;
      height = element.clientHeight;
      look();
    });
    element.addEventListener("scroll", look, { passive: true });
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", look);
      observer.disconnect();
    };
  }, [part, isThere]);
  return useCallback(() => {
    if (!part.current) return;
    part.current.scrollTop = part.current.scrollHeight;
    isAtEnd.current = true;
  }, [part]);
}
