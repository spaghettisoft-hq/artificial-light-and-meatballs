/** A word he said: where it is, and the letters that count. */
type Word = { at: number; end: number; bare: string };

/** Numbers a recogniser writes as digits, in names such as "Stage One". */
const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
/** From this many letters a name is so unlike other words that one letter may be off. */
const LONG = 8;

const plain = (text: string): string =>
  text
    .normalize("NFD")
    .toLowerCase()
    .replace(/\d+/gu, (digits) => DIGITS[Number(digits)] ?? digits)
    .replace(/[^\p{L}\p{N}]/gu, "")
    // He is made up, so a recogniser writes him down as it hears him. None of these is a word.
    .replace(/^spli(?:c|ss?)(?:e?y|ie)$/u, "splicey");

/**
 * Spells names the way ALM does. A recogniser hears "Marlowe", "coming soon" and "Lantern fish". A
 * wrong guess would change what he said, so a short name only takes the place of a word that differs in
 * silent letters. "Art" is never Scout, and "paid" is never Percy.
 */
export function spellNames(text: string, names: readonly string[]): string {
  const known = names
    .map((name) => ({ name: name.trim(), bare: plain(name), words: name.trim().split(/[\s-]+/u).length }))
    .filter(({ bare }) => bare.length > 1)
    .sort((a, b) => b.bare.length - a.bare.length);
  const words: Word[] = [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.]*/gu)].map(({ 0: word, index }) => {
    // "Marlow's" is Marlow, and the full stop after a name isn't in it.
    const own = word.replace(/['’]s?$|\.+$/u, "");
    return { at: index, end: index + own.length, bare: plain(own) };
  });
  let out = "";
  let from = 0;
  for (let index = 0; index < words.length; ) {
    const found = known.map((each) => ({ name: each.name, count: spans(words.slice(index, index + each.words + 1), each, text) })).find(({ count }) => count > 0);
    const first = words[index];
    const last = words[index + (found?.count ?? 1) - 1];
    if (found && first && last) {
      out += text.slice(from, first.at) + found.name;
      from = last.end;
    }
    index += found?.count ?? 1;
  }
  return out + text.slice(from);
}

/** How many of the next words are this name. 0 when they aren't. */
function spans(next: readonly Word[], name: { bare: string; words: number }, text: string): number {
  // One word more or less than the name has: "Lantern fish", "Stageone".
  for (const count of [name.words, name.words + 1, name.words - 1]) {
    const words = next.slice(0, count);
    if (count < 1 || words.length < count) continue;
    // A name doesn't run over the end of a sentence.
    if (words.slice(1).some(({ at }, index) => !/^[\s-]+$/u.test(text.slice(words[index]?.end, at)))) continue;
    const bare = words.map((word) => word.bare).join("");
    if (isSameName(bare, name.bare)) return count;
  }
  return 0;
}

function isSameName(heard: string, name: string): boolean {
  if (heard === name) return true;
  if (heard[0] !== name[0] || name.length < 4) return false;
  if (spelling(heard) === spelling(name)) return true;
  // A recogniser also mixes up sounds that are made alike.
  const alike = (bare: string) => spelling(bare).replace(/d/gu, "t").replace(/b/gu, "p").replace(/[vg]/gu, (letter) => (letter === "v" ? "f" : "k"));
  return name.length >= LONG && lettersApart(alike(heard), alike(name)) <= 1;
}

/** The letters, with every way to write one sound written the same. */
function spelling(bare: string): string {
  return bare
    .replace(/ph/gu, "f")
    .replace(/ck|[cq]/gu, "k")
    .replace(/x/gu, "ks")
    .replace(/z/gu, "s")
    .replace(/y/gu, "i")
    .replace(/(.)\1+/gu, "$1")
    .replace(/[ehw]+$/u, "");
}

function lettersApart(one: string, other: string): number {
  let row = Array.from({ length: other.length + 1 }, (_, index) => index);
  for (const [index, letter] of [...one].entries()) {
    const next = [index + 1];
    for (let at = 0; at < other.length; at++) next.push(Math.min((row[at + 1] ?? 0) + 1, (next[at] ?? 0) + 1, (row[at] ?? 0) + (letter === other[at] ? 0 : 1)));
    row = next;
  }
  return row.at(-1) ?? 0;
}
