import type { Section } from "../protocol";
import { type KeptLine, same } from "../store";
import type { CardSection } from "./cards/styles";
import { setWords } from "./edit/moves";
import type { Edit } from "./edit/shots";
import { type Caption, reword } from "./words/captions";

/** A line that he types in a cut: one of a card, with the card as he saw it, or a caption, whose id is in the slot. */
export type TypedAt = Pick<KeptLine, "seen" | "slot" | "words" | "before">;

const CAPTION = "caption/";

export const cardLine = (seen: CardSection, slot: string, words: string): TypedAt => ({ seen, slot, words, before: seen.text[slot] ?? "" });
export const captionLine = ({ id, text }: Caption, words: string): TypedAt => ({ slot: CAPTION + id, words, before: text });

const captionId = ({ seen, slot }: TypedAt): string | undefined => (!seen && slot.startsWith(CAPTION) ? slot.slice(CAPTION.length) : undefined);

export const labelOf = (line: TypedAt): string => (line.seen ? "Change a title" : "Change a caption");

/** What the line says now, or nothing when it is gone from the cut. */
export function wordsAt({ sections, captions = [] }: Edit, line: TypedAt): string | undefined {
  if (!line.seen) return captions.find(({ id }) => id === captionId(line))?.text;
  const section = sections.find(({ id }) => id === line.seen?.id);
  return section && (section.type === "card" ? (section.text[line.slot] ?? "") : "");
}

export const written = (edit: Edit, line: TypedAt, fps: number): Edit => (line.seen ? setWords(edit, line.seen.id, line.slot, line.words) : reword(edit, captionId(line) ?? "", line.words, fps));

/** The cut with the card or the caption as it was on his screen. */
export function asSeen(edit: Edit, line: TypedAt): Edit {
  const { seen, before } = line;
  if (seen) return withSection(edit, seen);
  const id = captionId(line);
  return wordsAt(edit, line) === before ? edit : { ...edit, captions: (edit.captions ?? []).map((caption) => (caption.id === id ? { ...caption, text: before } : caption)) };
}

function withSection(edit: Edit, seen: Section): Edit {
  const isSame = same(edit.sections.find(({ id }) => id === seen.id), seen);
  return isSame ? edit : { ...edit, sections: edit.sections.map((each) => (each.id === seen.id ? seen : each)) };
}
