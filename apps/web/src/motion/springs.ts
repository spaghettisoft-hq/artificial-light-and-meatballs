import { spring } from "motion/react";

/**
 * The three springs. Every movement in ALM uses one of these.
 *
 * snap    controls: a press, a toggle, a tooltip
 * glide   panels and cards: neighbors making room, a menu opening
 * settle  large moves: a card growing into the stage, a drop landing
 */
export const springs = {
  snap: { type: "spring", visualDuration: 0.14, bounce: 0 },
  glide: { type: "spring", visualDuration: 0.22, bounce: 0.1 },
  settle: { type: "spring", visualDuration: 0.3, bounce: 0.16 },
} as const;

export type SpringName = keyof typeof springs;

export type CssSpring = { duration: number; easing: string; css: string };

function toCss(name: SpringName): CssSpring {
  const { visualDuration, bounce } = springs[name];
  const css = spring({ keyframes: [0, 1], visualDuration, bounce }).toString();
  const space = css.indexOf(" ");
  return { duration: Number.parseFloat(css), easing: css.slice(space + 1), css };
}

/** The same springs as CSS easings, for transitions and element.animate. */
export const cssSprings: Record<SpringName, CssSpring> = {
  snap: toCss("snap"),
  glide: toCss("glide"),
  settle: toCss("settle"),
};

/**
 * Publishes --snap, --glide and --settle for stylesheets, as in
 * `transition: transform var(--glide)`. With reduced motion they become instant, so movement
 * stops, while --fade keeps opacity changes readable.
 */
export function installSprings(root: HTMLElement = document.documentElement): void {
  const query = matchMedia("(prefers-reduced-motion: reduce)");
  const apply = () => {
    for (const [name, value] of Object.entries(cssSprings)) {
      root.style.setProperty(`--${name}`, query.matches ? "1ms linear" : value.css);
    }
    root.style.setProperty("--fade", "120ms linear");
  };
  apply();
  query.addEventListener("change", apply);
}
