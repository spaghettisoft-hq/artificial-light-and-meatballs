import type { BeatSpan, Caption } from "./film";
import { isOnScreen } from "./timing";

/** About two short lines, which is as much as an eye takes in at a glance. */
const LONGEST = 64;

/** The words of each beat, in pieces short enough to read, shared out over the beat by length. */
export function captionsFor(beats: readonly BeatSpan[]): Caption[] {
  return beats
    .filter((beat) => beat.line.trim() !== "" && !isOnScreen(beat))
    .flatMap(({ at, frames, line, speaker }) => {
      const pieces = split(line);
      const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
      let said = 0;
      return pieces.flatMap((text) => {
        const from = Math.floor((said * frames) / total);
        said += text.length;
        const length = Math.floor((said * frames) / total) - from;
        if (length < 1) return [];
        return [{ at: at + from, frames: length, text, ...(speaker && { speaker }) }];
      });
    });
}

/** Breaks after a sentence if it can, then after a comma, then between words. */
function split(line: string): string[] {
  const words = line.trim().split(/\s+/u);
  const pieces: string[] = [];
  let rest = words;
  while (rest.length > 0) {
    const count = take(rest);
    pieces.push(rest.slice(0, count).join(" "));
    rest = rest.slice(count);
  }
  return pieces;
}

function take(words: readonly string[]): number {
  let fits = 0;
  let length = -1;
  for (const word of words) {
    length += word.length + 1;
    if (fits > 0 && length > LONGEST) break;
    fits += 1;
  }
  if (fits === words.length) return fits;
  // A break in the first third would leave a scrap on screen, so look only past it.
  for (const stop of [/[.!?\u2026]["\u201D\u2019)]*$/u, /[,;:\u2014]$/u]) {
    for (let count = fits; count > fits / 3; count--) {
      if (stop.test(words[count - 1] ?? "")) return count;
    }
  }
  // Do not leave one word alone at the end.
  return words.length - fits === 1 && fits > 2 ? fits - 1 : fits;
}
