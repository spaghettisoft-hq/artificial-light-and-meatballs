import { readHex } from "../../brands/ink";
import { whereOn } from "./letters";
import { contrast, type Crop, readTones, type Rect, rangeIn, type Tone, type Tones, under, veilNeeded } from "./tones";

/*
 * Makes the words on a design read, whatever picture is under them. It measures where each piece of text
 * lies, looks up how light the picture is there, and lays down just enough color. Often that is none.
 */

/** Large letters may do with less. These are the numbers in WCAG, with a little to spare. */
const LARGE = 3.2;
const SMALL = 4.6;
const LARGE_FROM = 5.5;
/** A mark is known by its shape, and its colors are not one color. */
const MARK = 2;
/** Words change to the other color only when it helps this much. */
const WORTH_IT = 0.12;
const FEATHER = 0.2;
/** More of the picture than this, and one even layer looks calmer than a fade. */
const MOST = 0.72;
/** Words in the very middle are common, because they snap there. Without this, two browsers could break the tie differently. */
const LEAN = 0.13;

/** One piece of text or a mark that lies on the picture. */
export type Lying = {
  rect: Rect;
  range: Tone;
  ink: string;
  /** The contrast it needs. */
  least: number;
  /** Its color is his, or a mark's own, or it lies half beside the picture. It keeps it. */
  isFixed: boolean;
};
type Side = "top" | "bottom" | "all";
type Layer = { side: Side; until: number; veil: string; alpha: number };

export function hexOf(color: string): string | undefined {
  const parts = /^rgba?\((\d+), (\d+), (\d+)/.exec(color)?.slice(1).map(Number);
  return parts ? `#${parts.map((part) => part.toString(16).padStart(2, "0")).join("")}` : (readHex(color) ?? undefined);
}

/** A picture in two colors has only those, so its lightness lies between theirs. */
export function inTwo({ ratio, cells }: Tones, dark: string, light: string): Tones {
  const [least, most] = [seen(dark), seen(light)];
  const tint = (value: number): number => 1 - (1 - least) * (1 - value * most);
  return { ratio, cells: cells.map(({ low, high }) => ({ low: tint(low), high: tint(high) })) };
}

function seen(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  return (0.2126 * (value >> 16) + 0.7152 * ((value >> 8) & 255) + 0.0722 * (value & 255)) / 255;
}

/** Where its color comes in from: the edge the words are nearer to. */
function sideOf({ y, h }: Rect): { side: Side; until: number } {
  const [down, up] = [y + h, 1 - y];
  const isUpper = down < up - LEAN;
  const until = isUpper ? down : up;
  return until > MOST ? { side: "all", until: 1 } : { side: isUpper ? "top" : "bottom", until };
}

/**
 * One layer of color for everything near the same edge, and the ink that goes with it. Two layers that
 * pull different ways would undo each other. Words with no color of their own may take the ground's
 * instead, so dark letters go on a pale sky without anybody asking.
 */
export function layersFor(lying: readonly Lying[], ground: string, ink: string): { layers: Layer[]; inks: string[] } {
  const sides = lying.map(({ rect }) => sideOf(rect));
  const isOne = sides.some(({ side }) => side === "all");
  const inks = lying.map((each) => each.ink);
  const layers: Layer[] = [];
  for (const side of isOne ? (["all"] as const) : (["top", "bottom"] as const)) {
    const here = lying.flatMap((each, index) => (isOne || sides[index]?.side === side ? [{ ...each, index }] : []));
    if (here.length === 0) continue;
    const choices = [ground, ink, "#000000", "#ffffff"].map((veil, order) => {
      const free = contrast(ink, veil) >= contrast(ground, veil) ? ink : ground;
      const alpha = Math.max(...here.map((each) => veilNeeded(each.isFixed ? each.ink : free, veil, each.range, each.least)));
      // The ground is what the design is painted with, so another color has to be clearly better.
      return { veil, free, alpha, cost: alpha + Math.min(order, 2) * WORTH_IT };
    });
    const best = choices.reduce((least, each) => (each.cost < least.cost ? each : least));
    for (const { index, isFixed } of here) if (!isFixed) inks[index] = best.free;
    const until = side === "all" ? 1 : Math.max(...here.map(({ index }) => sides[index]?.until ?? 0));
    if (best.alpha > 0) layers.push({ side, until, veil: best.veil, alpha: Math.min(1, best.alpha) });
  }
  return { layers, inks };
}

/** Below these nobody can read it. Every color he is offered is well above them. */
const UNREAD = { large: 2, small: 2.6 };
/** On a flat color, words with no color of their own take another one below these. */
const POOR = { large: 2.9, small: 3.5 };

/**
 * Run it after anything moved, or after the words changed. `data-unread` on the design then names the lines
 * that can't be read where they are, which only a color of his own or a place he gave them can bring about.
 */
export function veilCard(card: HTMLElement): void {
  const root = card.querySelector<HTMLElement>(".alm-design");
  const picture = root?.querySelector<HTMLElement>(".alm-design-picture");
  const veil = picture?.querySelector<HTMLElement>(".alm-design-veil");
  if (!root || !picture || !veil) return;
  const pieces = [...root.querySelectorAll<HTMLElement>("[data-slot], .alm-design-logo")];
  for (const piece of pieces) piece.style.removeProperty("--turned");
  delete root.dataset.unread;
  const look = getComputedStyle(root);
  const [ground = "#14161a", light = "#ffffff", ink = "#f4f2ee"] = ["--card-color", "--blue", "--card-ink"].map((name) => hexOf(look.getPropertyValue(name).trim()));
  const unread = new Set<string>();
  const small = Math.min(card.clientWidth, card.clientHeight) / 100;
  const isLargeType = (piece: HTMLElement): boolean => Number.parseFloat(getComputedStyle(piece).fontSize) / small >= LARGE_FROM;
  const shape = card.dataset.image === undefined ? root.querySelector<HTMLElement>(".alm-design-shape") : null;
  for (const piece of pieces) {
    if (!piece.dataset.slot) continue;
    const { on, off } = whereOn(piece, shape ?? picture);
    // Over a picture, the veil sees to it.
    const flats = [...(off ? [ground] : []), ...(on && shape ? [light] : [])];
    const isLarge = isLargeType(piece);
    const worst = (hex: string): number => Math.min(...flats.map((flat) => contrast(hex, flat)));
    const own = hexOf(getComputedStyle(piece).color) ?? ink;
    const isHis = piece.style.getPropertyValue("--ink") !== "";
    const best = isHis || worst(own) >= (isLarge ? POOR.large : POOR.small) ? own : [own, ink, ground, "#000000", "#ffffff"].reduce((most, hex) => (worst(hex) > worst(most) + WORTH_IT ? hex : most));
    if (shape && best !== own) piece.style.setProperty("--turned", best);
    if (worst(best) < (isLarge ? UNREAD.large : UNREAD.small)) unread.add(piece.dataset.slot);
  }
  const tell = () => unread.size > 0 && (root.dataset.unread = [...unread].join(" "));
  tell();
  if (card.dataset.image === undefined) return;
  const frame = picture.getBoundingClientRect();
  if (frame.width === 0) return;
  const known = readTones(root.dataset.tones);
  const tones = known && root.dataset.design === "duo" ? inTwo(known, ground, light) : known;
  const crop: Crop = { x: read(picture, "--cx", 50), y: read(picture, "--cy", 50), zoom: read(picture, "--zoom", 1) };

  const lying = pieces.flatMap((piece): (Lying & { piece: HTMLElement })[] => {
    const box = textBox(piece);
    const rect = overlap(box, frame);
    if (!rect) return [];
    const range = tones ? rangeIn(tones, under(rect, tones.ratio, frame.width / frame.height, crop)) : { low: 0, high: 1 };
    const isMark = piece.dataset.slot === undefined;
    const style = getComputedStyle(piece);
    const own = isMark ? root.dataset.logoInk : hexOf(style.color);
    if (!own) return [];
    const isLarge = isLargeType(piece);
    const isInside = rect.w * rect.h * frame.width * frame.height > 0.85 * box.width * box.height;
    const isFixed = isMark || !isInside || piece.style.getPropertyValue("--ink") !== "";
    return [{ piece, rect, range, ink: own, least: isMark ? MARK : isLarge ? LARGE : SMALL, isFixed }];
  });
  const { layers, inks } = layersFor(lying, ground, ink);
  for (const [index, { piece, ink: own }] of lying.entries()) if (inks[index] && inks[index] !== own) piece.style.setProperty("--turned", inks[index]);
  veil.style.backgroundImage = layers.map(gradient).join(", ") || "none";
  for (const [index, { piece, rect, range, least }] of lying.entries()) {
    const slot = piece.dataset.slot;
    const { veil: over = ground, alpha = 0 } = layers.find(({ side }) => side === "all" || side === sideOf(rect).side) ?? {};
    // One layer can't help a dark and a light line at once.
    if (slot && veilNeeded(inks[index] ?? ink, over, range, least === LARGE ? UNREAD.large : UNREAD.small) > alpha + 0.001) unread.add(slot);
  }
  tell();
}

const read = (node: HTMLElement, property: string, fallback: number): number => Number(node.style.getPropertyValue(property) || fallback);

/** The letters, not the room around them. */
function textBox(piece: HTMLElement): DOMRect {
  if (piece.dataset.slot === undefined) return piece.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(piece);
  const box = range.getBoundingClientRect();
  return box.width > 0 ? box : piece.getBoundingClientRect();
}

function overlap(box: DOMRect, frame: DOMRect): Rect | undefined {
  const [left, right] = [Math.max(box.left, frame.left), Math.min(box.right, frame.right)];
  const [top, bottom] = [Math.max(box.top, frame.top), Math.min(box.bottom, frame.bottom)];
  if (right - left < 1 || bottom - top < 1) return undefined;
  return { x: (left - frame.left) / frame.width, y: (top - frame.top) / frame.height, w: (right - left) / frame.width, h: (bottom - top) / frame.height };
}

function gradient({ side, until, veil, alpha }: Layer): string {
  const value = Number.parseInt(veil.slice(1), 16);
  const rgb = `${value >> 16} ${(value >> 8) & 255} ${value & 255}`;
  const stop = (part: number, at: number): string => `rgb(${rgb} / ${(alpha * part).toFixed(3)}) ${(at * 100).toFixed(1)}%`;
  if (side === "all") return `linear-gradient(${stop(1, 0)}, ${stop(1, 1)})`;
  // Full strength up to the far side of the words, then away in a curve, so there is no edge to see.
  const fade = [[1, 0], [1, until], [0.74, until + FEATHER * 0.25], [0.35, until + FEATHER * 0.6], [0.1, until + FEATHER * 0.85], [0, until + FEATHER]] as const;
  return `linear-gradient(to ${side === "top" ? "bottom" : "top"}, ${fade.map(([part, at]) => stop(part, at)).join(", ")})`;
}
