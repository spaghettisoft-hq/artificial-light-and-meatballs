import type { FxStack } from "../../apps/web/src/protocol/index.ts";
import { keyOf } from "../cache.ts";

/** Raise this when the same stack comes out another way than before, so nothing older stands in for it. */
export const FX_ENGINE = 1;

/** Objects with their fields in one order, however somebody wrote them down. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, one]) => [name, sorted(one)]));
}

/**
 * One name for what effects look like: the nodes, their order, and the frames they are over. Which version of which stack it is
 * doesn't matter, because that changes nothing that anybody sees.
 */
export function fxStackHash({ nodes, output }: Pick<FxStack, "nodes" | "output">, range?: readonly [number, number]): string {
  return keyOf(sorted({ engine: FX_ENGINE, nodes, output, ...(range && { range }) }));
}
