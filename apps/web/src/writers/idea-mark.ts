/**
 * A short mark of an idea, which a round of writers keeps in its job as `ideaMark`. With it ALM knows later
 * whether the idea is still the one they wrote from. Space around and between the words doesn't count.
 */
export function ideaMark(idea: string | undefined): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const letter of (idea ?? "").trim().replace(/\s+/g, " ")) {
    const code = letter.codePointAt(0) ?? 0;
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}
