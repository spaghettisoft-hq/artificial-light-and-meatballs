import { fitCard, renderCard } from "../player";
import { type Piece, TEXTS, type TextSlot } from "../player/cards/design";
import type { Store } from "../store";
import { pictureUrlOf } from "./Artwork";
import { apart, type Box, carryBox, frameOf, toPlace } from "./places";
import { measureAll, show } from "./pieces";
import type { Size } from "./sizes";
import { cardOf, type Version } from "./version";
import { reshape } from "./versions";

/** Wide enough that nothing rounds. It is never seen. */
const SHORT_SIDE = 600;

/**
 * A version in another shape. One he hasn't touched lays itself out again. In one he has, every piece keeps
 * its corner, and pieces that would land on each other move apart. That takes a look at the real letters.
 */
export async function layOut(store: Store, version: Version, size: Size): Promise<Version> {
  const next = reshape(version, size, version.places);
  if (Object.keys(version.places).length === 0) return next;
  return draw(store, next, (drawing) => {
    show(drawing, version.places);
    fitCard(drawing);
    const frame = frameOf(size);
    const measured = measureAll(drawing);
    const old = frameOf(version);
    const boxes = new Map<Piece, Box>(
      [...measured].map(([piece, box]) => {
        const place = version.places[piece];
        return [piece, place ? carryBox(place, { frame: old, h: box.h }, { frame, h: box.h }) : box];
      }),
    );
    const places = Object.fromEntries([...apart(boxes, frame)].map(([piece, box]) => [piece, toPlace(box, frame, measured.get(piece)?.size)]));
    return { ...next, places };
  });
}

/** The lines that nobody can read where they are, as the file will have them. */
export const unreadIn = (store: Store, version: Version): Promise<TextSlot[]> =>
  draw(store, version, (drawing) => {
    fitCard(drawing);
    const unread = drawing.querySelector<HTMLElement>(".alm-design")?.dataset.unread?.split(" ") ?? [];
    return TEXTS.filter((slot) => unread.includes(slot));
  });

/** Draws a version out of sight, for as long as it takes to look at it. */
async function draw<T>(store: Store, version: Version, look: (drawing: HTMLElement) => T): Promise<T> {
  const { width, height } = version;
  const scale = SHORT_SIDE / Math.min(width, height);
  const host = document.createElement("div");
  Object.assign(host.style, { position: "fixed", left: "-9999px", top: "0", width: `${width * scale}px`, height: `${height * scale}px`, visibility: "hidden" });
  const [background, logo] = [pictureUrlOf(store, version.picture?.id), pictureUrlOf(store, version.mark?.id)];
  const drawing = renderCard(cardOf(version), { ...(background && { background }), ...(logo && { logo }) });
  host.append(drawing);
  document.body.append(host);
  try {
    await drawing.querySelector<HTMLImageElement>(".alm-design-logo")?.decode().catch(() => undefined);
    return look(drawing);
  } finally {
    host.remove();
  }
}
