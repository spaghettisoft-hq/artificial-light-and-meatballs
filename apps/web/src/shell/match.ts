/**
 * How well a text answers a query, or 0. Every word must appear. Starts of words beat middles,
 * and a short text beats a long one.
 */
export function score(query: string, text: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = text.toLowerCase();
  if (words.length === 0 || haystack === "") return 0;
  let total = 0;
  for (const word of words) {
    const at = haystack.indexOf(word);
    if (at < 0) return 0;
    const starts = at === 0 || /[\s“"'(.-]/.test(haystack[at - 1] ?? " ") || haystack.includes(` ${word}`);
    total += (starts ? 3 : 1) + (at === 0 ? 2 : 0);
  }
  return total / words.length + Math.min(1, query.length / haystack.length);
}

/** Splits a text into plain and matching pieces, for showing why it was found. */
export function pieces(query: string, text: string): { text: string; hit: boolean }[] {
  const words = query.split(/\s+/).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length === 0) return [{ text, hit: false }];
  return text
    .split(new RegExp(`(${words.join("|")})`, "gi"))
    .map((piece, index) => ({ text: piece, hit: index % 2 === 1 }))
    .filter((piece) => piece.text !== "");
}
