import type { Unit } from "../protocol/providers";

/** What Splicey can be told that something is. The words about each are in `splicey/map/facts.ts`. */
export type Kind = "scene" | "line" | "shot" | "take" | "drawing" | "place" | "character" | "set" | "project" | "workspace" | "campaign" | "cut" | "asset" | "note" | "field";

type Said = Record<`data-${string}`, string | undefined>;

/**
 * What an element on the page is, for Splicey, who sees a page only through this. Spread it on the outermost
 * element of the thing. An id is enough, because the words come from the store. `state` is for what only the page
 * knows, in its own words, such as "Drawn before you changed this scene".
 */
export const is = (kind: Kind, id: string, part?: string, state?: string): Said => ({
  "data-is": [kind, id, part].filter(Boolean).join(" "),
  "data-state-words": state || undefined,
});

type Press = {
  /** In hundredths of `unit`, as it stands now. `unknown` when a press costs something and nobody knows yet how much. */
  cost?: number | "unknown" | undefined;
  /** What the provider counts in. Credits, when nobody says. */
  unit?: Unit | undefined;
  /** What it does can't be undone, so only the director's own finger presses it. */
  isFinal?: boolean;
};

/**
 * What pressing this does, in one sentence, where its label doesn't say all of it. Everything that spends needs one.
 * The UI SDK leaves whatever has `data-agent-confirm` to a person.
 */
export const does = (what: string, { cost, unit, isFinal }: Press = {}): Said => ({
  "data-press": what,
  "data-cost": cost === undefined ? undefined : String(cost),
  "data-cost-unit": cost !== undefined && unit === "usd" ? unit : undefined,
  "data-final": isFinal ? "" : undefined,
  "data-agent-confirm": cost !== undefined || isFinal ? what : undefined,
});

/** For the button that is the thing itself, such as the picture of a place on a sheet. It is on the map as a press on that thing, and not once more. */
export const opens = (what: string): Said => ({ "data-opens": what });
