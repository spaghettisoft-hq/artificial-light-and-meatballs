import type { PrevisSpec } from "./engine";

/**
 * A short mark of a spec, which a scene keeps next to the clip that was made from it. With it everybody knows whether
 * the clip still shows the shot as it is. The order of the fields doesn't count, because the studio has one of its own.
 */
export const previsMark = (spec: PrevisSpec): string => shortMark(spec);

/** The same for anything that JSON can say. */
export function shortMark(value: unknown): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const letter of sorted(value)) {
    const code = letter.codePointAt(0) ?? 0;
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

function sorted(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sorted).join()}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value) ?? "";
  const fields = Object.entries(value).filter(([, one]) => one !== undefined && one !== null);
  return `{${fields.sort(([one], [other]) => (one < other ? -1 : 1)).map(([name, one]) => `${JSON.stringify(name)}:${sorted(one)}`).join()}}`;
}
