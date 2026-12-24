import { type ReactNode, useLayoutEffect, useRef } from "react";

/** Smaller than this it is no title any more, and a word that long may break. */
const LEAST = 0.4;

/** A little less than what fits, because letters are not exactly as much smaller as they are told to be. */
const SPARE = 0.995;

/** Where a browser breaks a line by itself: at a space, and after a hyphen or a dash. */
const BREAKS = /\s+|(?<=[-–—])/;

/**
 * A big title that gets smaller before a word of it breaks. It goes inside the element that has the font, around
 * its text or the field he writes it in, and follows every letter, the width and a font that arrives late.
 */
export function WholeWords({ children }: { children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  /** Every word on a line of its own, never seen and at full size. So it is as wide as the longest. */
  const words = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const [element, longest] = [box.current, words.current];
    if (!element || !longest || typeof ResizeObserver === "undefined") return undefined;
    const read = () => {
      const text = element.querySelector<HTMLElement>("[data-value]")?.dataset.value ?? element.textContent ?? "";
      longest.dataset.words = text.split(BREAKS).join("\n");
    };
    const fit = () => {
      // Not in whole pixels, or a letter could be over the edge by half of one.
      const [room, wide] = [element.getBoundingClientRect().width, longest.getBoundingClientRect().width];
      const size = wide > room && room > 0 ? Math.max(LEAST, (room / wide) * SPARE) : 1;
      element.style.setProperty("--whole", String(size));
      // It is as tight as at full size. A length in `em` would come down from the title as pixels.
      element.style.setProperty("--whole-spacing", `${(Number.parseFloat(getComputedStyle(longest).letterSpacing) || 0) * size}px`);
    };
    const change = () => {
      read();
      fit();
    };
    change();
    const text = new MutationObserver(change);
    text.observe(element, { subtree: true, childList: true, characterData: true, attributeFilter: ["data-value"] });
    const size = new ResizeObserver(fit);
    size.observe(element);
    size.observe(longest);
    return () => {
      text.disconnect();
      size.disconnect();
    };
  }, []);
  return (
    <>
      <span className="whole-words" ref={box}>
        {children}
      </span>
      <span className="whole-words-size" aria-hidden="true">
        <i ref={words} />
      </span>
    </>
  );
}
