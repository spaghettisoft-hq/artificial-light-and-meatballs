import * as z from "zod/mini";

/** Milliseconds since 1970, but steady for as long as a page is open. Marks and words are both on it, and it goes on after a reload. */
export const clock = (): number => performance.timeOrigin + performance.now();

/** How far a text is, in letters, at the end of a part of it, and from when to when he said that part. */
export const times = z.array(z.tuple([z.number(), z.number(), z.number()]));
export type Times = z.infer<typeof times>;

/** A word, or none, without what a second hearing may write in another way. */
const bare = (word = ""): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The same word on one side of a pause counts for as much as being this many letters nearer. */
const SAME_WORD = 8;

/**
 * When he said which part of a phrase. Nobody says it for each word, but each piece of the draft has its time. The
 * phrase was heard again as a whole, so a piece ends about as many letters on, and behind the same word or before it.
 */
export function timesOf(text: string, pieces: readonly { from: number; to: number; text?: string }[]): Times {
  const words = [...text.matchAll(/\S+/gu)].map(({ 0: word, index }) => ({ at: index, bare: bare(word) }));
  const wordsOf = (piece?: { text?: string }) => piece?.text?.split(/\s+/u) ?? [];
  const known = pieces.reduce((sum, piece) => sum + (piece.text ? piece.text.length + 1 : 0), 0);
  const unheard = pieces.reduce((sum, piece) => sum + (piece.text === undefined ? piece.to - piece.from : 0), 0);
  let end = 0;
  return pieces.map((piece, index) => {
    const { from, to, text: said } = piece;
    if (index === pieces.length - 1) return [text.length, from, to];
    // One that has no words has its share of what the others leave.
    const guess = end + (said === undefined ? (Math.max(0, text.length - known) * (to - from)) / unheard : said ? said.length + 1 : 0);
    const [last, first] = [bare(wordsOf(piece).at(-1)), bare(wordsOf(pieces[index + 1])[0])];
    let least = Number.POSITIVE_INFINITY;
    const after = end;
    for (const [place, word] of words.entries()) {
      if (word.at < after) continue;
      const same = Number(last !== "" && last === words[place - 1]?.bare) + Number(first !== "" && first === word.bare);
      const off = Math.abs(word.at - guess) - same * SAME_WORD;
      if (off < least) [least, end] = [off, word.at];
    }
    return [end, from, to];
  });
}

/** Puts words between what stands before and after them, with the space and the capital they need there. */
export function joinWords(before: string, words: string, after: string, isNewParagraph = false): { text: string; end: number; added: string } {
  // Only after a whole sentence. Somebody who thinks in the middle of one goes on with it.
  const isBreak = isNewParagraph && /[.!?…]["'”’)]*[^\S\n]*$/u.test(before);
  const isStart = isBreak || /(^|[.!?…]["'”’)]*\s*|\n\s*)$/u.test(before);
  const said = isStart ? words.charAt(0).toUpperCase() + words.slice(1) : words;
  const added = (isBreak ? "\n\n" : before && !/\s$/u.test(before) ? " " : "") + said + (after && !/^[\s.,!?;:]/u.test(after) ? " " : "");
  return { text: before + added + after, end: before.length + added.length, added };
}

/** Where a place in a text is after he changed something in it. */
export function movedPlace(place: number, before: string, after: string): number {
  const limit = Math.min(before.length, after.length);
  let same = 0;
  while (same < limit && before[same] === after[same]) same += 1;
  if (place <= same) return place;
  let tail = 0;
  while (tail < limit - same && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  // Inside of what he changed, the end of it is as good as any.
  return after.length - Math.min(tail, before.length - place);
}
