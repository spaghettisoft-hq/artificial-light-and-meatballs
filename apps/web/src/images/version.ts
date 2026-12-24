import type { DataOf } from "../protocol";
import { type Design, isDesign, type Piece, readPlace, TEXTS, type TextSlot, writePlace } from "../player/cards/design";
import { type Crop, readCrop, writeCrop } from "../player/cards/tones";
import { type Colors, schemesFrom } from "./colors";
import type { Places } from "./places";
import type { Words } from "./words";

/*
 * A version of a picture is a `cut` with one `design` card in it. So it has the same history, undo, notes,
 * rights check and export as a film, and the renderer draws it with the very same template. Its other sizes
 * are cuts too, and `versionOf` says whose they are.
 */

type CutData = DataOf<"cut">;
export type Look = Pick<CutData, "sections" | "mix" | "format">;

export type Picture = {
  id: string;
  /** How light it is where, from `writeTones`. */
  tones?: string;
};
/** A mark, and the color it mostly is. */
export type Mark = { id: string; ink?: string };
/** A typeface by its CSS name. One that doesn't ship with ALM comes from a file in the library. */
export type Face = { family: string; fileId?: string };

export type Version = {
  design: Design;
  words: Words;
  colors: Colors;
  crop: Crop;
  /** Colors he gave one piece of text. */
  inks: Partial<Record<TextSlot, string>>;
  /** Empty until he moves something. From then on every piece has a place. */
  places: Places;
  picture?: Picture;
  mark?: Mark;
  face?: Face;
  width: number;
  height: number;
};

const FPS = 24;
const PIECES: readonly Piece[] = [...TEXTS, "logo"];
const isFilled = ([, value]: [string, string | undefined]): boolean => value !== undefined && value !== "";

export function writeVersion({ design, words, colors, crop, inks, places, picture, mark, face, width, height }: Version): Look {
  const slots = Object.entries({
    design,
    ...words,
    ...colors,
    crop: picture && writeCrop(crop),
    tones: picture?.tones,
    logoInk: mark?.ink,
    face: face?.family,
    ...Object.fromEntries(TEXTS.map((slot) => [`${slot}Color`, inks[slot]])),
    ...Object.fromEntries(PIECES.map((piece) => [`${piece}At`, places[piece] && writePlace(places[piece])])),
  }).filter(isFilled);
  const card = {
    id: "card",
    type: "card" as const,
    frames: FPS,
    template: "design",
    text: Object.fromEntries(slots) as Record<string, string>,
    ...(picture && { background: picture.id }),
    ...(mark && { logoAssetId: mark.id }),
    ...(face?.fileId && { fontAssetId: face.fileId }),
  };
  return { sections: [card], mix: { tracks: [], scores: [], duckDb: 0, targetLufs: -16 }, format: { width, height, fps: FPS } };
}

/** Nothing for a cut that is not a design, such as a film's. */
export function readVersion({ sections, format }: Look): Version | undefined {
  const [card] = sections;
  if (card?.type !== "card" || card.template !== "design" || !isDesign(card.text.design)) return undefined;
  const { text, background, logoAssetId, fontAssetId } = card;
  const { title = "", line = "", fine = "", ground, ink, accent, tones, logoInk, face } = text;
  const [plain] = schemesFrom([]);
  const colors = ground && ink && accent ? { ground, ink, accent } : plain;
  if (!colors) return undefined;
  return {
    design: card.text.design,
    words: { title, line, fine },
    colors,
    crop: readCrop(text.crop),
    inks: Object.fromEntries(TEXTS.flatMap((slot) => (text[`${slot}Color`] ? [[slot, text[`${slot}Color`]]] : []))),
    places: Object.fromEntries(PIECES.flatMap((piece) => { const place = readPlace(text[`${piece}At`]); return place ? [[piece, place]] : []; })),
    ...(background && { picture: { id: background, ...(tones && { tones }) } }),
    ...(logoAssetId && { mark: { id: logoAssetId, ...(logoInk && { ink: logoInk }) } }),
    ...(face && { face: { family: face, ...(fontAssetId && { fileId: fontAssetId }) } }),
    width: format.width,
    height: format.height,
  };
}

/** What a version asks the player's own card to draw. */
export function cardOf(version: Version): { template: string; text: Record<string, string> } {
  const [card] = writeVersion(version).sections;
  return card?.type === "card" ? { template: card.template, text: card.text } : { template: "missing", text: {} };
}
