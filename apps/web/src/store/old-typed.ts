import * as z from "zod/mini";
import { section } from "../protocol/kinds";
import type { KeptLine } from "./typed";

/*
 * Until December 2026 words typed on a picture were only in localStorage, in a different way for each
 * room. What an earlier release left there is brought over once.
 */
const CARDS = "alm.draft.cards";
const PICTURES = "alm.draft.words.";
const cards = z.array(z.object({ cutId: z.string(), slot: z.string(), words: z.string(), seen: section }));
const picture = z.record(z.string(), z.object({ words: z.string(), base: z.string() }));

const keys = () => Object.keys(localStorage).filter((key) => key === CARDS || key.startsWith(PICTURES)).sort();

export function oldLines(): KeptLine[] {
  try {
    return keys().flatMap((key): KeptLine[] => {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      const kept = (line: Pick<KeptLine, "cutId" | "seen" | "slot" | "words" | "before">): KeptLine => ({
        ...line, says: undefined, id: [key, line.cutId, line.seen?.id ?? "", line.slot].join("/"), owner: key, holder: key, at: 0,
      });
      if (key === CARDS) return (cards.safeParse(saved).data ?? []).map(({ cutId, slot, words, seen }) => kept({ cutId, seen, slot, words, before: (seen.type === "card" && seen.text[slot]) || "" }));
      const cutId = key.slice(PICTURES.length).split(".")[0] ?? "";
      return Object.entries(picture.safeParse(saved).data ?? {}).map(([slot, { words, base }]) => kept({ cutId, slot, words, before: base }));
    });
  } catch {
    // This device keeps nothing.
    return [];
  }
}

export function dropOldLines(lines: readonly KeptLine[]): void {
  for (const { owner } of lines) localStorage.removeItem(owner);
}
