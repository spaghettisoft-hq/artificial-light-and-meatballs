import type { DataOf } from "../../../web/src/protocol/index.ts";
import type { Snapshot } from "../snapshot.ts";
import { rowsOf } from "./breakdown.ts";

type Line = DataOf<"pitch">["lines"][number];

/** Neither a capital, a comma, a "ya" nor a note in brackets makes it another line. */
export const plainly = (text: string): string => text.toLowerCase().replace(/\[[^\]]*\]/g, " ").replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\bya\b/g, "yeah");
/** What somebody says, or what happens when nobody says anything. */
export const wordsOf = ({ text, action }: Pick<Line, "text" | "action">): string => plainly(text || (action ?? ""));

const SHORTEST_OF_HIS = 3;
/** Whether these words are in his idea. A word or two of his are in every sentence. */
export function isHis(now: Snapshot, words: string): boolean {
  const plain = plainly(words);
  return plain.split(" ").length >= SHORTEST_OF_HIS && ` ${plainly(now.project.data.idea ?? "")} `.includes(` ${plain} `);
}

/**
 * Tells whether two names are two people. They are when the script has both, or when his idea has the second one too.
 * Otherwise one is only what somebody else calls the same person, such as "Musk" and "Elon Musk".
 */
export type Others = (name: string, inScript: string) => boolean;
export function othersIn(now: Snapshot, script: readonly Line[]): Others {
  const names = (all: readonly { speaker?: string | undefined }[]): ReadonlySet<string> => new Set(all.map(({ speaker = "" }) => plainly(speaker)).filter(Boolean));
  const [here, his] = [names(script), names(rowsOf(now, "idea"))];
  return (name, inScript) => name !== "" && inScript !== "" && name !== inScript && (here.has(name) || his.has(inScript));
}

/**
 * Whether these rows of his are said in the script word for word, in his order and by whom he gave them to. It may break a
 * row into two lines or join two.
 */
export function isSaid(rows: readonly { speaker: string; text: string }[], script: readonly Line[], isOther: Others): boolean {
  const words = script.filter(({ text }) => text).flatMap(({ text, speaker = "" }) => plainly(text).split(" ").map((word) => ({ word, by: plainly(speaker) })));
  let at = 0;
  return rows.every((row) => {
    const by = plainly(row.speaker);
    const his = plainly(row.text).split(" ");
    const isHere = (start: number): boolean => his.every((word, index) => words[start + index]?.word === word && (!by || !isOther(by, words[start + index]?.by ?? "")));
    const start = words.findIndex((_, index) => index >= at && isHere(index));
    at = start + his.length;
    return start >= 0;
  });
}

/** Each line with the row it belongs to. One that is only the writer's goes with the line before it, or the first one after. */
export type InRow = { line: Line; row: string };
export function withRows(lines: readonly Line[]): InRow[] {
  let row = lines.find((line) => line.row)?.row ?? "";
  return lines.map((line) => ({ line, row: (row = line.row ?? row) }));
}

/**
 * Whether these lines are in the script as they are, one after the other. In another order, or said by somebody else in
 * it, they are another way.
 */
export function isInIt(lines: readonly Line[], script: readonly Line[], isOther: Others): boolean {
  let at = 0;
  return lines.every((line) => {
    const speaker = plainly(line.speaker ?? "");
    const next = script.findIndex((one, index) => index >= at && wordsOf(one) === wordsOf(line) && !isOther(speaker, plainly(one.speaker ?? "")));
    at = next + 1;
    return next >= 0;
  });
}
