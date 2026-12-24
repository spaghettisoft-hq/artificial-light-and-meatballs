import type { StripController } from "./controller";

/** The controller behind each strip on the page. In a file of its own, so asking for one doesn't bring the player along. */
export const strips = new WeakMap<Element, StripController>();

export const stripOf = (root: Element): StripController | undefined => strips.get(root);
