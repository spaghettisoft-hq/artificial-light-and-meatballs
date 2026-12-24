import type { Piece, TextSlot } from "../player/cards/design";

/** What he calls each piece of a design. */
export const NAMES: Record<Piece, string> = { title: "headline", line: "second line", fine: "small print", logo: "logo" };

/** For the page and for whoever asked the worker for a file. */
export const unreadLine = (slots: readonly TextSlot[]): string => `The ${slots.map((slot) => NAMES[slot]).join(" and the ")} can’t be read on what is behind ${slots.length > 1 ? "them" : "it"}.`;
