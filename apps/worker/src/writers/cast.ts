import type { DataOf } from "../../../web/src/protocol/index.ts";
import type { Vendor } from "../../../web/src/protocol/settings.ts";
import { WRITERS as MODEL_OF } from "../agents/standing.ts";
import type { Model } from "../agents/types.ts";

/** How ALM signs what the writers do. */
export const WRITERS = "The writers";

/** Each angle, and what its card says until the writer has a title. */
export const LENSES = {
  true: "Going for painfully true",
  genre: "Shooting it as the wrong kind of film",
  turn: "Hiding something until the end",
  worse: "Making it steadily worse",
  official: "Filling in the forms",
  outsider: "Asking the wrong person",
} as const;
/** What a card says instead when his idea is the whole film. */
export const NO_LENS = "Reading your idea from start to end";
type Lens = keyof typeof LENSES;
const IN_ORDER: readonly Lens[] = ["true", "genre", "turn", "worse", "official", "outsider"];

/** The studio's own three, one from each vendor. */
const HOUSE: readonly Model[] = Object.values(MODEL_OF);

/** Without a lens there is only his film. */
export type Writer = { model: Model; lens: Lens | undefined };

/**
 * Who writes this round. An idea that is only a start gives each an angle nobody else has, and a different one
 * next round, so a writer doesn't come back with the same kind of joke. An angle brings people and a story of its
 * own, so a whole film gets none. Without anybody named it is whoever the director set.
 */
export function writersFor(round: number, wanted: readonly DataOf<"pitch">["writer"][], set: readonly Vendor[], isWhole = false): Writer[] {
  const models = wanted.length > 0 ? wanted.flatMap(modelFor) : HOUSE.filter(({ vendor }) => set.includes(vendor));
  return models.map((model, index) => ({ model, lens: isWhole ? undefined : (IN_ORDER[(index + (round - 1) * (models.length + 1)) % IN_ORDER.length] ?? "true") }));
}

function modelFor({ vendor, model }: DataOf<"pitch">["writer"]): Model[] {
  const known = HOUSE.find((one) => one.vendor === vendor);
  return known ? [{ ...known, model: model || known.model }] : [];
}
