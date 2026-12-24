import { type Piece, type Place, TEXTS } from "../player/cards/design";
import { wordBoxes } from "../player/cards/letters";
import { type Box, frameOf, type Places, toPlace } from "./places";
import type { Size } from "./sizes";

/*
 * Reads and moves the pieces of a design that is on the page. A drag changes the drawing itself, so it
 * follows the hand without React, and the version is written once, when the hand lets go.
 */

/** A little spare width, so letters set in exactly their own width never wrap differently. */
const SPARE = 0.6;

export type Measured = Box & { size?: number };

export const drawingIn = (host: HTMLElement | null): HTMLElement | null => host?.querySelector<HTMLElement>(".alm-card") ?? null;

export function pieceIn(drawing: HTMLElement, piece: Piece): HTMLElement | null {
  const found = drawing.querySelector<HTMLElement>(piece === "logo" ? ".alm-design-logo" : `[data-slot="${piece}"]`);
  return found?.dataset.blank === undefined ? found : null;
}

export function pieceAt(target: EventTarget | null): Piece | null {
  const found = target instanceof Element ? target.closest<HTMLElement>("[data-slot], [data-part=logo]") : null;
  if (!found) return null;
  return found.dataset.part === "logo" ? "logo" : (TEXTS.find((slot) => slot === found.dataset.slot) ?? null);
}

/** Screen pixels in one hundredth of the short side. */
export const unitOf = (drawing: HTMLElement): number => {
  const { width, height } = drawing.getBoundingClientRect();
  return Math.min(width, height) / 100;
};

/** Where a piece is. For text, that is its letters and not the room around them. */
export function measurePiece(drawing: HTMLElement, node: HTMLElement): Measured {
  const frame = drawing.getBoundingClientRect();
  const unit = unitOf(drawing);
  const outer = node.getBoundingClientRect();
  const isText = node.dataset.slot !== undefined;
  const across = (isText && lettersOf(node)) || outer;
  const spare = isText && node.dataset.placed === undefined ? SPARE : 0;
  // Placed text keeps its box, so that a drag never makes it narrower.
  const { left, width } = isText && node.dataset.placed !== undefined ? outer : across;
  const style = getComputedStyle(node);
  // The room that holds hanging letters is not part of the box anybody sees.
  const hang = isText ? Number.parseFloat(style.paddingTop) : 0;
  const box = { x: (left - frame.left) / unit, y: (outer.top + hang - frame.top) / unit, w: width / unit + spare, h: (outer.height - 2 * hang) / unit };
  if (!isText) return box;
  const align = style.textAlign;
  const x = align === "center" ? box.x - spare / 2 : align === "end" || align === "right" ? box.x - spare : box.x;
  return { ...box, x, size: Number.parseFloat(style.fontSize) / unit };
}

/** How far the letters reach. */
function lettersOf(node: HTMLElement): { left: number; width: number } | null {
  const boxes = wordBoxes(node);
  const [left, right] = [Math.min(...boxes.map((box) => box.left)), Math.max(...boxes.map((box) => box.right))];
  return right > left ? { left, width: right - left } : null;
}

const PIECES: readonly Piece[] = [...TEXTS, "logo"];

export function measureAll(drawing: HTMLElement): Map<Piece, Measured> {
  return new Map(
    PIECES.flatMap((piece) => {
      const node = pieceIn(drawing, piece);
      return node ? [[piece, measurePiece(drawing, node)] as const] : [];
    }),
  );
}

/** The places that would leave everything exactly where it is now. */
export function placesOf(drawing: HTMLElement, size: Size): Places {
  const frame = frameOf(size);
  return Object.fromEntries([...measureAll(drawing)].map(([piece, box]) => [piece, toPlace(box, frame, box.size)]));
}

/** Puts pieces somewhere on the drawing itself, the way the card's template would. */
export function show(drawing: HTMLElement, places: Places): void {
  const root = drawing.querySelector<HTMLElement>(".alm-design");
  if (!root) return;
  root.dataset.free = "";
  for (const piece of PIECES) {
    const place: Place | undefined = places[piece];
    const node = pieceIn(drawing, piece);
    if (!place || !node) continue;
    node.dataset.placed = "";
    for (const [property, value] of [["--x", place.x], ["--y", place.y], ["--w", place.w], ["--size", place.size]] as const) {
      if (value !== undefined) node.style.setProperty(property, String(value));
    }
    if (place.size !== undefined) node.dataset.fit = `${place.size} 1.4`;
  }
}
