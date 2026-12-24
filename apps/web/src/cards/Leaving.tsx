import { useLayoutEffect, useRef } from "react";
import { Slate } from "../art";
import { prefersReducedMotion } from "../motion";

/** A card on its way out. It is only a picture of the card. The next one is there and works already. */
export type Gone = { key: number; element: HTMLElement; rect: DOMRect; to: DOMRect | undefined; isReady: boolean; number: number; film: string; take: number };

const SLATE_MS = 420;
const FLY_MS = 380;

/** Takes the card's likeness before the next one is in its place. */
export function likenessOf(card: HTMLElement): Pick<Gone, "element" | "rect"> {
  const rect = card.getBoundingClientRect();
  const element = card.cloneNode(true) as HTMLElement;
  // A copy of a canvas or a video is empty. The still under them is what he saw.
  element.querySelectorAll(".card-film").forEach((film) => film.remove());
  element.querySelectorAll("[id]").forEach((each) => each.removeAttribute("id"));
  element.removeAttribute("data-card-now");
  element.style.removeProperty("translate");
  return { element, rect };
}

/** Ready: the slate snaps, and the card goes to the side. Anything else goes up to its small picture, where he can follow it. */
export function Leaving({ gone, word = "Ready", onEnd }: { gone: Gone; word?: string; onEnd: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const end = useRef(onEnd);
  const { element, rect, to, isReady, number, film, take } = gone;
  useLayoutEffect(() => {
    end.current = onEnd;
  });
  useLayoutEffect(() => {
    const host = box.current;
    if (!host) return undefined;
    host.prepend(element);
    if (prefersReducedMotion() || typeof host.animate !== "function") {
      const timer = setTimeout(() => end.current(), 120);
      return () => clearTimeout(timer);
    }
    const flight = isReady
      ? host.animate([{ transform: "none" }, { transform: `translate(${window.innerWidth}px, -40px) rotate(7deg)` }], { duration: FLY_MS, delay: SLATE_MS, easing: "cubic-bezier(.5,0,.9,.6)", fill: "forwards" })
      : host.animate(
          [{ transform: "none", opacity: 1 }, { transform: to ? `translate(${to.left + to.width / 2 - rect.left - rect.width / 2}px, ${to.top + to.height / 2 - rect.top - rect.height / 2}px) scale(${to.width / rect.width})` : `translateX(-${window.innerWidth}px)`, opacity: 0.5 }],
          { duration: FLY_MS, easing: "cubic-bezier(.3,0,.5,1)", fill: "forwards" },
        );
    flight.onfinish = () => end.current();
    return () => flight.cancel();
  }, [element, rect, to, isReady]);
  return (
    <div className="card-gone" ref={box} aria-hidden="true" inert style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
      {isReady && (
        <span className="card-stamp">
          <Slate size="100%" production={film} scene={number} take={take} />
          <strong>{word}</strong>
        </span>
      )}
    </div>
  );
}
