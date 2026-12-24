import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../motion";

/** The studio sends a bit more of a pitch this often. The words spread out over the wait for the next bit. */
const CATCH_UP_MS = 1_100;
const FASTEST_MS = 33;

/**
 * How many letters of a text that keeps growing to show, so it reads as being written and not
 * pasted in lumps. A text that was finished when it came on screen is there at once.
 */
export function useReveal(length: number, isWriting: boolean): number {
  const [shown, setShown] = useState(isWriting ? 0 : length);
  const at = useRef(shown);
  const isDone = !isWriting && at.current >= length;
  useEffect(() => {
    if (isDone || prefersReducedMotion()) {
      at.current = length;
      setShown(length);
      return undefined;
    }
    const from = at.current;
    const began = performance.now();
    const perMs = Math.max(1 / FASTEST_MS, (length - from) / CATCH_UP_MS);
    // By the clock, so a slow device shows bigger steps and not later words.
    const timer = setInterval(() => {
      at.current = Math.min(length, from + (performance.now() - began) * perMs);
      setShown(Math.floor(at.current));
      if (at.current >= length) clearInterval(timer);
    }, FASTEST_MS);
    return () => clearInterval(timer);
  }, [length, isDone]);
  return shown;
}

/** Hands out the revealed letters, one text after another. */
export function dealLetters(count: number): (text: string) => string {
  let left = count;
  return (text) => {
    const part = text.slice(0, Math.max(0, left));
    left -= text.length;
    return part;
  };
}
