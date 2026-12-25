import type { DataOf } from "../../../web/src/protocol/index.ts";
import { HOUSE, writerAt } from "../agents/models.ts";
import type { Model } from "../agents/types.ts";
import { detail, log } from "../log.ts";
import { fromVendor, type Vendor } from "../providers/legacy.ts";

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

/** Without a lens there is only his film. */
export type Writer = { model: Model; lens: Lens | undefined };

/**
 * Who writes this round. An idea that is only a start gives each an angle nobody else has, and a different one
 * next round, so a writer doesn't come back with the same kind of joke. An angle brings people and a story of its
 * own, so a whole film gets none. Without anybody named it is whoever the director set.
 */
export async function writersFor(round: number, wanted: readonly DataOf<"pitch">["writer"][], set: readonly Vendor[], signal: AbortSignal, isWhole = false): Promise<Writer[]> {
  const house = HOUSE.map(({ provider }) => provider);
  /** The house's own sit where they always sat, and anybody else after them. */
  const seat = (vendor: Vendor): number => (house.indexOf(fromVendor(vendor) ?? "") + HOUSE.length + 1) % (HOUSE.length + 1);
  const chosen = wanted.length > 0 ? wanted : set.toSorted((a, b) => seat(a) - seat(b)).map((vendor) => ({ vendor, model: "" }));
  const found = await Promise.allSettled(chosen.map(({ vendor, model }) => writerAt(fromVendor(vendor) ?? "", signal, model)));
  const models = found.flatMap((one) => (one.status === "fulfilled" && one.value ? one.value : []));
  const away = found.flatMap((one) => (one.status === "rejected" ? [one.reason as unknown] : []));
  // The others write without somebody who isn't there. When nobody is left, that is why.
  for (const error of away) log("a writer isn't there", { error: detail(error) });
  if (models.length === 0 && away.length > 0) throw away[0];
  return models.map((model, index) => ({ model, lens: isWhole ? undefined : (IN_ORDER[(index + (round - 1) * (models.length + 1)) % IN_ORDER.length] ?? "true") }));
}
