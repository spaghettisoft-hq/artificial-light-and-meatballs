const ARROWS = ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"] as const;
export type Arrow = (typeof ARROWS)[number];
export const isArrow = (key: string | undefined): key is Arrow => ARROWS.some((each) => each === key);

const linesIn = (card: Element | undefined): HTMLElement[] => [...(card?.querySelectorAll<HTMLElement>(".pitch-line") ?? [])];

/** The pitch he is reading with the keys: its place in the row, or -1. */
export const cardInHand = (table: Element | null): number => [...(table?.querySelectorAll(".pitch") ?? [])].findIndex((card) => card.contains(document.activeElement));

/**
 * Moves from line to line, and across to the next pitch at the same height. Safari's Tab goes past
 * buttons, so without this the table needs a mouse there.
 */
export function walkLines(table: Element | null, arrow: Arrow): void {
  const cards = [...(table?.querySelectorAll(".pitch") ?? [])].filter((card) => linesIn(card).length > 0);
  const card = cards.findIndex((each) => each.contains(document.activeElement));
  const line = linesIn(cards[card]).findIndex((each) => each === document.activeElement);
  const across = arrow === "ArrowRight" ? 1 : arrow === "ArrowLeft" ? -1 : 0;
  const down = arrow === "ArrowDown" ? 1 : arrow === "ArrowUp" ? -1 : 0;
  const to = linesIn(cards[card < 0 ? 0 : clamp(card + across, cards.length)]);
  const next = to[line < 0 ? 0 : clamp(line + down, to.length)];
  next?.focus({ preventScroll: true });
  next?.scrollIntoView({ block: "nearest" });
}

const clamp = (index: number, length: number): number => Math.max(0, Math.min(length - 1, index));
