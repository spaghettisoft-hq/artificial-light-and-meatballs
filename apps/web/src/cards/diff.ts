export type Part = { text: string; is: "same" | "gone" | "new" };

/** With less than this in common it is another sentence, and a word here and there that stayed would only confuse. */
const ALIKE = 0.4;

/** What is different between two texts, word by word. The parts together are both texts, spaces and all. */
export function difference(before: string, after: string): Part[] {
  const [old, now] = [wordsIn(before), wordsIn(after)];
  const kept = longest(old, now);
  const words = kept.filter(([at]) => old[at]?.trim()).length;
  if (words < ALIKE * Math.max(count(old), count(now))) return [{ text: before, is: "gone" as const }, { text: `${before.trim() ? " " : ""}${after}`, is: "new" as const }].filter(({ text }) => text.trim());
  const parts: Part[] = [];
  const add = (text: string, is: Part["is"]) => {
    const last = parts.at(-1);
    if (last?.is === is) last.text += text;
    else parts.push({ text, is });
  };
  let [i, j] = [0, 0];
  for (const [at, to] of [...kept, [old.length, now.length] as const]) {
    for (; i < at; i += 1) add(old[i] ?? "", "gone");
    for (; j < to; j += 1) add(now[j] ?? "", "new");
    if (at < old.length) add(now[to] ?? "", "same");
    [i, j] = [at + 1, to + 1];
  }
  return parts;
}

/** Words, what stands between them, and the spaces. */
const wordsIn = (text: string): string[] => text.trim().match(/\s+|[\p{L}\p{N}’'-]+|[^\s\p{L}\p{N}]+/gu) ?? [];
const count = (words: readonly string[]): number => words.filter((word) => word.trim()).length;

/** The places of the words that both have, in the same order. */
function longest(a: readonly string[], b: readonly string[]): [number, number][] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const at = (i: number, j: number): number => table[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const row = table[i];
      if (row) row[j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const found: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) found.push([i++, j++]);
    else if (at(i + 1, j) >= at(i, j + 1)) i += 1;
    else j += 1;
  }
  return found;
}
