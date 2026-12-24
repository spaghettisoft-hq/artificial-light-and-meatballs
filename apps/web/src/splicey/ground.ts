import { type RefObject, useLayoutEffect } from "react";
import { layoutRect } from "../motion";

/** The film along the bottom of the window is what the director points at, so Splicey stands on it. `--ground` says how high that is. */
const GROUND = "--ground";
/** The same for buttons in his corner. On a phone a room has both. */
const CORNER = "--corner";
/** On a phone the rooms are under it, and under those the edge that belongs to the phone. */
const TABS = 120;
/** As far from the right as his button reaches. */
const REACH = 70;

type Stands = (box: { left: number; width: number; bottom: number }) => boolean;
const isLast: Stands = ({ bottom }) => window.innerHeight - bottom < TABS;
/** A strip may be under them too. */
const isInCorner: Stands = ({ left, width, bottom }) => bottom > window.innerHeight / 2 && left + width > window.innerWidth - REACH;

/** What he stands on may load late, change its height with what it shows, or be moved by what is around it. */
function standOn(name: string, ground: HTMLElement | null | undefined, counts: Stands): (() => void) | undefined {
  const { style } = document.documentElement;
  if (!ground || typeof ResizeObserver === "undefined") return undefined;
  const measure = () => {
    const { left, top, width, height } = layoutRect(ground);
    style.setProperty(name, height > 0 && counts({ left, width, bottom: top + height }) ? `${Math.round(window.innerHeight - top)}px` : "0px");
  };
  const observer = new ResizeObserver(measure);
  for (let at: HTMLElement | null = ground; at; at = at.parentElement) observer.observe(at);
  window.addEventListener("resize", measure);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", measure);
    style.removeProperty(name);
  };
}

/** The film strip of a project. */
export function useGround(body: RefObject<HTMLElement | null>, layout: string): void {
  useLayoutEffect(() => standOn(GROUND, body.current?.querySelector<HTMLElement>(":scope > .strip"), isLast), [body, layout]);
}

/** The `ref` of the buttons at the bottom of a room, which he would lie on. */
export const inCorner = (buttons: HTMLElement | null) => standOn(CORNER, buttons, isInCorner);

export const groundNow = (): number => Math.max(...[GROUND, CORNER].map((name) => Number.parseFloat(document.documentElement.style.getPropertyValue(name)) || 0));
