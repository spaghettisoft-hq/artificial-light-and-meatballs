import { el, slot, text } from "./dom";
import type { CardTemplate } from "./templates";
import { readCrop } from "./tones";

/*
 * A poster, a social card, a thumbnail or a logo: a picture, up to three pieces of text and a mark. One
 * design in any shape, because everything is measured from the card's own box. CSS lays it out until
 * somebody moves a piece. From then on every piece keeps the place in its `...At` slot.
 */

/**
 * full    the picture everywhere, with the words low on it
 * half    the picture beside a block of color with the words
 * big     the words are the picture, and the picture is a detail
 * framed  a picture on a wall, with a label
 * duo     the picture in two colors, with the words across it
 */
export const DESIGNS = ["full", "half", "big", "framed", "duo"] as const;
export type Design = (typeof DESIGNS)[number];

export const TEXTS = ["title", "line", "fine"] as const;
export type TextSlot = (typeof TEXTS)[number];
export type Piece = TextSlot | "logo";

export const isDesign = (name: string | undefined): name is Design => DESIGNS.some((each) => each === name);

/** Room kept clear at the edge. This and every size below are hundredths of the short side, like `cqmin`. */
export const MARGIN = 7;

/** The largest and the smallest each text may be. In between, it is as large as its room allows. */
const SIZES: Record<Design, Record<TextSlot, string>> = {
  full: { title: "20 4", line: "4.4 2.4", fine: "2.5 1.7" },
  half: { title: "24 4", line: "3.9 2.3", fine: "2.4 1.7" },
  big: { title: "46 5", line: "4.6 2.4", fine: "2.5 1.7" },
  framed: { title: "8.4 3.4", line: "3.3 2.1", fine: "2.2 1.7" },
  duo: { title: "36 6", line: "4.6 2.4", fine: "2.6 1.7" },
};

/**
 * Where a piece sits: across and down in hundredths of the room between the margins, so 0 and 100 are the
 * margins in every shape. Then its width, and for text the size of its letters.
 */
export type Place = { x: number; y: number; w: number; size?: number };

export function readPlace(value: string | undefined): Place | undefined {
  const [x = Number.NaN, y = Number.NaN, w = Number.NaN, size] = (value ?? "").split(" ").map(Number);
  if (![x, y, w].every(Number.isFinite) || w <= 0) return undefined;
  return { x, y, w, ...(size !== undefined && size > 0 && { size }) };
}

export const writePlace = ({ x, y, w, size }: Place): string =>
  [x, y, w, ...(size === undefined ? [] : [size])].map((value) => Number(value.toFixed(2))).join(" ");

function put(node: HTMLElement, place: Place): void {
  node.dataset.placed = "";
  node.style.setProperty("--x", String(place.x));
  node.style.setProperty("--y", String(place.y));
  node.style.setProperty("--w", String(place.w));
}

/** For text that is added once the pieces have places of their own, and has none yet. */
const NEW_PLACES: Record<TextSlot, Place> = {
  title: { x: 0, y: 40, w: 80, size: 14 },
  line: { x: 0, y: 78, w: 58, size: 4.4 },
  fine: { x: 0, y: 100, w: 44, size: 2.5 },
};
const PLACES = ["titleAt", "lineAt", "fineAt", "logoAt"] as const;
const isFree = (slots: Readonly<Record<string, string>>): boolean => PLACES.some((each) => slots[each]);

function words(name: TextSlot, value: string | undefined, sizes: string, slots: Readonly<Record<string, string>>): HTMLElement | undefined {
  const node = slot(name, text("p", `alm-design-${name}`, value));
  if (!node) return undefined;
  const place = readPlace(slots[`${name}At`]) ?? (isFree(slots) ? NEW_PLACES[name] : undefined);
  node.dir = "auto";
  node.dataset.fit = place?.size === undefined ? sizes : `${place.size} 1.4`;
  if (place) put(node, place);
  const color = slots[`${name}Color`];
  if (color && /^#[0-9a-f]{6}$/iu.test(color)) node.style.setProperty("--ink", color);
  return node;
}

export const design: CardTemplate = (slots, logo) => {
  const name = isDesign(slots.design) ? slots.design : "full";
  const picture = el("div", "alm-design-picture", el("div", "alm-design-photo"), el("div", "alm-design-tint"), el("div", "alm-design-veil"));
  picture.dataset.part = "picture";
  const { x, y, zoom } = readCrop(slots.crop);
  for (const [property, value] of [["--cx", x], ["--cy", y], ["--zoom", zoom]] as const) picture.style.setProperty(property, String(value));

  const mark = logo ? el("img", "alm-design-logo") : undefined;
  if (mark instanceof HTMLImageElement && logo) {
    mark.src = logo;
    mark.alt = "";
    mark.draggable = false;
    mark.dataset.part = "logo";
    const place = readPlace(slots.logoAt);
    if (place) put(mark, place);
  }
  const sizes = SIZES[name];
  const copy = el("div", "alm-design-words", words("title", slots.title, sizes.title, slots), words("line", slots.line, sizes.line, slots));
  const shape = el("div", "alm-design-shape");
  shape.dataset.initial = [...(slots.title?.trim() ?? "")][0]?.toLocaleUpperCase() ?? "";
  const root = el("div", "alm-design", shape, picture, copy, words("fine", slots.fine, sizes.fine, slots), mark);
  root.dataset.design = name;
  if (slots.tones) root.dataset.tones = slots.tones;
  if (slots.logoInk) root.dataset.logoInk = slots.logoInk;
  if (slots.face) root.dataset.faced = "";
  if (isFree(slots)) root.dataset.free = "";
  return root;
};
