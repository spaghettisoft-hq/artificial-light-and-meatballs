/** How a card or a meme looks is in its text too: its colors, its typeface, its shape and where things sit. Nobody wrote those. */
const LOOKS = new Set(["design", "ground", "ink", "accent", "crop", "tones", "face", "logoInk", "fit", "at", "shape", "from", "to"]);

/** What a card is painted with. A color of one line was chosen to read on this ground, so they only make sense together. */
const SCHEME = ["ground", "ink", "accent"];

export const isPaint = (slot: string): boolean => SCHEME.includes(slot) || slot.endsWith("Color");
export const hasOtherScheme = (was: Readonly<Record<string, unknown>>, now: Readonly<Record<string, unknown>>): boolean => SCHEME.some((slot) => was[slot] !== now[slot]);

export const isLook = (slot: string): boolean => LOOKS.has(slot) || /(At|Color)$/.test(slot);
