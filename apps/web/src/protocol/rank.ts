import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

/** A rank between two neighbors, such as "a0V" between "a0" and "a1". `null` is an end. */
export function rankBetween(before: string | null, after: string | null): string {
  return generateKeyBetween(before, after);
}

export function ranksBetween(before: string | null, after: string | null, count: number): string[] {
  return generateNKeysBetween(before, after, count);
}

/** Ranks compare by bytes. They are ASCII, so this is the same as `<`. */
export function compareRank(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
