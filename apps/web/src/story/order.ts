import { ranksBetween } from "../protocol";

/** Ranks for `count` new items at `index`. Two items with the same rank stay together in front. */
export function ranksAt(orders: readonly string[], index: number, count = 1): string[] {
  const before = orders[index - 1] ?? null;
  const after = orders.slice(index).find((order) => before === null || order > before) ?? null;
  return ranksBetween(before, after, count);
}

export function rankAt(orders: readonly string[], index: number): string {
  const [rank] = ranksAt(orders, index);
  if (rank === undefined) throw new Error("One rank was asked for.");
  return rank;
}
