import type { ClipboardEvent } from "react";
import { pasteText } from "../shell/typing";
import { speakersIn } from "../story/parse";

/** Lines of an email or a PDF break where the page ended. Shorter ones are lines on purpose. */
const SHORTEST_WRAP = 45;
const LONGEST_WRAP = 100;
/** How full every line but the last has to be, against the longest one. */
const FULL = 0.75;

/**
 * Text from a document, an email or a web page, as he would have typed it: his lines and his paragraphs, and
 * nothing of the page they stood on. It takes no word away and changes none.
 */
export function cleanPaste(text: string): string {
  const plain = text
    .replace(/\f/g, "\n\n")
    // Word has a character of its own for a new line within a paragraph.
    .replace(/\r\n?|[\v\u0085\u2028]/g, "\n")
    .replace(/\u2029/g, "\n\n")
    .replace(/[\u200b\u2060\ufeff\u00ad]/g, "")
    .replace(/[\t\u00a0\u2000-\u200a\u202f\u205f\u3000]+/g, " ");
  // A few words go in the middle of a line, with the space he copied.
  if (!plain.includes("\n")) return plain;
  const words = plain
    .trim()
    .split(/\n(?:[ ]*\n)+/)
    .map((block) => unwrap(block.split("\n").map((line) => line.trim().replace(/^[•·▪◦‣●○]\s*/, "• "))).join("\n"))
    .join("\n\n");
  // What stands at its edges keeps it apart from the words he puts it between.
  return words && edge(/^\s*/.exec(plain)) + words + edge(/\s*$/.exec(plain));
}

/** The space at one end: a new paragraph, a new line, a space or nothing. */
function edge(found: RegExpExecArray | null): string {
  const space = found?.[0] ?? "";
  const lines = space.split("\n").length - 1;
  return lines > 0 ? "\n".repeat(Math.min(lines, 2)) : space && " ";
}

/** One paragraph in one line again, when the lines are only as long as a page was wide. */
function unwrap(lines: readonly string[]): readonly string[] {
  const longest = Math.max(...lines.map((line) => line.length));
  const isPageWide = lines.length > 2 && longest >= SHORTEST_WRAP && longest <= LONGEST_WRAP && lines.slice(0, -1).every((line) => line.length >= longest * FULL);
  const isList = lines.some((line) => /^(?:• |[-*–] |\d+[.)] )/.test(line));
  return isPageWide && !isList && speakersIn(lines).length === 0 ? [lines.join(" ")] : lines;
}

/** For a field that can hold a page. It puts the clean text in as one step, and shows him the end of it. */
export function tidyPaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
  const { currentTarget: element, clipboardData } = event;
  const all = clipboardData.getData("text");
  if (!all) return;
  const tidy = cleanPaste(all);
  // With nothing before it there is nothing to keep it apart from.
  const clean = element.selectionStart === 0 ? tidy.trimStart() : tidy;
  // He goes on at the end of it, which can be far below.
  requestAnimationFrame(() => element.selectionEnd === element.value.length && element.scrollIntoView({ block: "end" }));
  // The browser does it best where there is nothing to clean.
  if (clean !== all && pasteText(clean)) event.preventDefault();
}
