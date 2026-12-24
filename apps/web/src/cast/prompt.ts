import type { DataOf } from "../protocol";

/** One piece of what a model is told, and where it came from: a note's ID or a field's name. */
export type PromptPart = { key: string; text: string };

type Character = Pick<DataOf<"character">, "name" | "description" | "notes" | "wardrobe" | "mannerisms" | "outfits" | "usualOutfitId">;
type Place = Pick<DataOf<"set">, "name" | "description" | "notes" | "seating">;

/** What comes before how somebody moves. */
export const MANNERISMS = "Mannerisms";

/**
 * The words added to every prompt that shows this character. The dossier shows exactly this, so
 * anything that builds a prompt has to call it too. It keeps the director's words as he wrote them.
 */
export function characterWords({ name, description, notes, wardrobe, mannerisms, outfits, usualOutfitId }: Character): PromptPart[] {
  const usual = outfits?.find(({ id }) => id === usualOutfitId);
  return parts([
    { key: "name", text: name },
    { key: "description", text: description },
    ...notes.map(({ id, text }) => ({ key: id, text })),
    { key: "wardrobe", text: labeled("Wears", usual ? usual.words || usual.name : wardrobe) },
    { key: "mannerisms", text: labeled(MANNERISMS, mannerisms) },
  ]);
}

/** What comes before the seats of a place. */
export const SEATS = "Who is where, seen from the front, unless the scene says otherwise";

/** The same for a set, a prop or a screen. */
export function setWords({ name, description, notes, seating = "" }: Place): PromptPart[] {
  return parts([
    { key: "name", text: name },
    { key: "description", text: description },
    { key: "notes", text: notes },
    { key: "seating", text: labeled(SEATS, seating) },
  ]);
}

/** One paragraph, ready to send. */
export const promptText = (words: readonly PromptPart[]): string => words.map(({ text }) => text).join(" ");

const parts = (all: readonly PromptPart[]): PromptPart[] =>
  all.flatMap(({ key, text }) => {
    const clean = text.trim().replace(/\s*\n+\s*/g, ". ").replace(/([.!?])\. /g, "$1 ");
    if (!clean) return [];
    return [{ key, text: /[.!?…]["”’)]?$/.test(clean) ? clean : `${clean}.` }];
  });

const labeled = (label: string, text: string) => (text.trim() ? `${label}: ${text.trim()}` : "");
