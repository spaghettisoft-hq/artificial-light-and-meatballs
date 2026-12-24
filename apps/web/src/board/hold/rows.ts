import { type Line, wordsIn } from "./model";

/** Letters in the widest row on a page. */
export const WIDEST = 58;

/** One row of a page, as long as what it says. `from` counts the letters before it. */
export type Row = { row: number; from: number; length: number; isQuiet: boolean; line: string };

export function wrap(text: string): string[] {
  const rows: string[] = [];
  let row = "";
  for (const word of text.split(/\s+/)) {
    if (row && row.length + 1 + word.length > WIDEST) {
      rows.push(row);
      row = word;
    } else row = row ? `${row} ${word}` : word;
  }
  return row ? [...rows, row] : rows;
}

/** A take as the rows of a page, with a gap before each part. */
export function rowsOf(lines: readonly Line[]): Row[] {
  const rows: Row[] = [];
  let [row, letters] = [0, 0];
  let part = lines[0]?.part;
  for (const line of lines) {
    const words = wordsIn(line);
    if (line.part !== part) row += 1;
    part = line.part;
    let from = letters;
    for (const text of wrap(words)) {
      rows.push({ row: row++, from, length: text.length, isQuiet: !line.text, line: line.id });
      from += text.length + 1;
    }
    letters += words.length;
  }
  return rows;
}

export const lettersIn = (lines: readonly Line[]): number => lines.reduce((sum, line) => sum + wordsIn(line).length, 0);

/** The lines as far as they are shown, the last one maybe cut short. */
export function shownOf(lines: readonly Line[], letters: number): { line: Line; words: string }[] {
  let left = letters;
  return lines.flatMap((line) => {
    const words = wordsIn(line).slice(0, Math.max(0, left));
    left -= wordsIn(line).length;
    return words ? [{ line, words }] : [];
  });
}

/** Words without what a writer may change about them: capitals, quotes and dashes. */
export const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
