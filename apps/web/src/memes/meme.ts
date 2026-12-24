import { readingFrames } from "../film/timing";
import type { Section } from "../film";
import type { DataOf } from "../protocol";
import { readSpot } from "../player/cards/memes";

/*
 * A meme is a cut: a picture or a clip, and one sign with the words. This reads one and writes one, for
 * the room, the writers and the crew, so all three can make exactly the same things.
 */

type CutData = DataOf<"cut">;
export type MemeCut = Pick<CutData, "sections" | "mix" | "format"> & { signs: NonNullable<CutData["signs"]> };
type Spot = { x: number; y: number };

/**
 * over    big words on the picture, above and below what matters
 * bar     the words on white, and the picture whole under them
 * line    one line of dialogue, like a subtitle
 * open    the words alone on black, then the clip
 * poster, note, sign    words with no picture at all
 */
export const LAYOUTS = ["over", "bar", "line", "open", "poster", "note", "sign"] as const;
export type Layout = (typeof LAYOUTS)[number];
export const SHAPES = ["original", "1:1", "9:16", "16:9"] as const;
export type Shape = (typeof SHAPES)[number];

/** The words a layout has room for, in reading order. */
export const slotsOf = (layout: Layout): readonly string[] => (layout === "over" ? ["top", "bottom"] : layout === "sign" ? ["head", "words"] : ["words"]);

export const needsPicture = (layout: Layout): boolean => ["over", "bar", "line", "open"].includes(layout);
export const needsClip = (layout: Layout): boolean => layout === "open";
/** Words he can put anywhere on the picture. */
export const canMoveWords = (layout: Layout): boolean => layout === "over" || layout === "line";

export type Picture = {
  assetId: string;
  media: "image" | "video";
  /** Width over height. */
  ratio: number;
  /** What part of a clip plays, in frames of the cut. A picture has neither. */
  in: number;
  frames: number;
  /** What stays in view when the frame is narrower than the picture, in hundredths. */
  focus: Spot;
};

export type Meme = {
  layout: Layout;
  words: Record<string, string>;
  /** Where he put them, for the ones he moved. */
  places: Record<string, Spot>;
  picture?: Picture;
  shape: Shape;
  muted: boolean;
};

/** How much of the frame the white above a picture gets, at least. */
const BAR = 0.24;
const SHORT_SIDE = 1080;
const LONG_SIDE = 1920;
const STILL_SECONDS = 3;
const RATIOS: Record<Exclude<Shape, "original">, number> = { "1:1": 1, "9:16": 9 / 16, "16:9": 16 / 9 };
const MIDDLE: Spot = { x: 50, y: 50 };

export const isStill = ({ picture }: Meme): boolean => picture?.media !== "video";

/** Width over height of the finished thing. */
export function ratioOf({ shape, picture, layout }: Meme): number {
  if (shape !== "original") return RATIOS[shape];
  if (!picture) return 1;
  const within = (ratio: number, narrowest: number): number => Math.min(LONG_SIDE / SHORT_SIDE, Math.max(narrowest, ratio));
  // The white is extra room above a tall picture, so it never covers a face at the top of it.
  if (layout === "bar") return within(picture.ratio, SHORT_SIDE / LONG_SIDE) * (1 - BAR);
  return within(picture.ratio, SHORT_SIDE / LONG_SIDE);
}

function sizeOf(ratio: number): { width: number; height: number } {
  const even = (value: number): number => Math.round(value / 2) * 2;
  return ratio >= 1 ? { width: even(SHORT_SIDE * ratio), height: SHORT_SIDE } : { width: SHORT_SIDE, height: even(SHORT_SIDE / ratio) };
}

type Window = { fit: "cover" | "contain"; at: Spot; from: number; to: number };

/** Where the picture goes. Under a bar it stays whole when there is room, and the two sit together in the middle. */
export function windowOf(meme: Meme): Window {
  const { layout, picture } = meme;
  const at = picture?.focus ?? MIDDLE;
  const height = picture ? ratioOf(meme) / picture.ratio : 1;
  if (layout !== "bar") return { fit: "cover", at, from: 0, to: 1 };
  if (height > 1 - BAR + 0.001) return { fit: "cover", at, from: BAR, to: 1 };
  const from = (1 - BAR - height) / 2 + BAR;
  return { fit: "contain", at: { x: 50, y: Math.min(100, (from / (1 - height)) * 100) }, from, to: from + height };
}

/** Which ways there is more picture than frame, so that dragging it shows something else. */
export function canCrop(meme: Meme): { x: boolean; y: boolean } {
  const { picture } = meme;
  if (!picture || windowOf(meme).fit === "contain") return { x: false, y: false };
  const spare = picture.ratio / ratioOf(meme);
  return { x: spare > 1.01, y: spare < 0.99 };
}

const written = ({ x, y }: Spot): string => `${x.toFixed(1)} ${y.toFixed(1)}`;

/** The cut that shows this. `fps` is the cut's own. */
export function writeMeme(meme: Meme, fps: number): MemeCut {
  const { layout, words, places, picture, shape, muted } = meme;
  const { fit, at, from, to } = windowOf(meme);
  const said = Object.fromEntries(slotsOf(layout).map((slot) => [slot, words[slot] ?? ""]));
  const text = {
    ...said,
    shape,
    ...Object.fromEntries(slotsOf(layout).flatMap((slot) => (places[slot] ? [[`${slot}At`, written(places[slot])]] : []))),
    ...(layout === "bar" && { from: from.toFixed(4), to: to.toFixed(4) }),
  };
  const sections: Section[] = [];
  const opening = layout === "open" ? readingFrames(Object.values(said).join(" "), fps) : 0;
  if (opening) sections.push({ id: "opening", type: "card", frames: opening, template: "ground", text: {} });
  if (picture?.media === "video") {
    sections.push({ id: "picture", type: "clip", assetId: picture.assetId, in: picture.in, frames: picture.frames, fit, muted, focus: { x: at.x / 100, y: at.y / 100 } });
  } else {
    sections.push({ id: "picture", type: "card", frames: STILL_SECONDS * fps, template: "ground", text: { fit, at: written(at) }, ...(picture && { background: picture.assetId }) });
  }
  const length = opening || sections.reduce((sum, section) => sum + section.frames, 0);
  return {
    sections,
    signs: [{ id: "words", at: 0, frames: length, template: `meme-${layout}`, text }],
    mix: { tracks: [], scores: [], duckDb: 0, targetLufs: -14 },
    format: { ...sizeOf(ratioOf(meme)), fps },
  };
}

type Facts = Pick<DataOf<"asset">, "width" | "height">;

/** The layout a sign belongs to, if it is a meme's. */
export const templateLayout = (template: string | undefined): Layout | undefined => LAYOUTS.find((one) => template === `meme-${one}`);

/** What a cut with these signs is called when it is a meme. */
export function nameIn(signs: CutData["signs"]): string | undefined {
  const layout = templateLayout(signs?.[0]?.template);
  return layout && nameOf({ layout, words: signs?.[0]?.text ?? {} });
}

/** The meme in a cut, or nothing when the cut is something else, such as an agent's own idea. */
export function readMeme(cut: Pick<CutData, "sections" | "signs">, assetOf: (id: string) => Facts | undefined): Meme | undefined {
  const sign = cut.signs?.[0];
  const layout = templateLayout(sign?.template);
  const section = cut.sections.at(-1);
  if (!sign || !layout || !section) return undefined;
  const { text } = sign;
  const slots = slotsOf(layout);
  const picture = readPicture(section, assetOf);
  if (needsPicture(layout) && !picture) return undefined;
  return {
    layout,
    words: Object.fromEntries(slots.map((slot) => [slot, text[slot] ?? ""])),
    places: Object.fromEntries(slots.flatMap((slot) => (text[`${slot}At`] ? [[slot, readSpot(text[`${slot}At`], "50 50")]] : []))),
    ...(picture && { picture }),
    shape: SHAPES.find((one) => one === text.shape) ?? "original",
    muted: section.type === "clip" && section.muted,
  };
}

function readPicture(section: Section, assetOf: (id: string) => Facts | undefined): Picture | undefined {
  const assetId = section.type === "card" ? section.background : section.assetId;
  const asset = assetId ? assetOf(assetId) : undefined;
  if (!assetId || !asset) return undefined;
  const ratio = asset.width && asset.height ? asset.width / asset.height : 1;
  if (section.type !== "clip") {
    const isWhole = section.type === "card" && section.text.fit === "contain";
    const focus = section.type === "card" && !isWhole ? readSpot(section.text.at, "50 50") : MIDDLE;
    return { assetId, media: "image", ratio, in: 0, frames: 0, focus };
  }
  // A whole picture has nothing to crop, so its place says where the bar is and not what he chose.
  const focus = section.focus && section.fit === "cover" ? { x: section.focus.x * 100, y: section.focus.y * 100 } : MIDDLE;
  return { assetId, media: "video", ratio, in: section.in, frames: section.frames, focus };
}

/** What a notice says at the top until he writes something better. */
export const HEADING = "Notice";

/** The same joke told another way. Words move to the slots the new layout has. */
export function relayout(meme: Meme, layout: Layout): Meme {
  const said = slotsOf(meme.layout).map((slot) => meme.words[slot] ?? "").filter((words) => words.trim());
  const slots = slotsOf(layout);
  if (layout === "sign" && said.length === 1) said.unshift(HEADING);
  const words = Object.fromEntries(slots.map((slot, index) => [slot, index === slots.length - 1 ? said.slice(index).join("\n") : (said[index] ?? "")]));
  // No picture means no clip playing on underneath, with its sound.
  const { picture, ...rest } = meme;
  return { ...rest, layout, words, places: {}, ...(picture && needsPicture(layout) && { picture }) };
}

/** Lines he typed, by the place he typed them in, each with what it said before. */
type Lines = Readonly<Record<string, { words: string; base: string }>>;

/** A meme with these in its lines. One for a place that it hasn't goes in the nearest. */
export function withLines(meme: Meme, lines: Lines, which: "words" | "base" = "words"): Meme {
  const slots = slotsOf(meme.layout);
  const nearest = (slot: string) => (slot === "bottom" || slot === "words" ? slots.at(-1) : slots[0]) ?? "words";
  const said = Object.entries(lines).map(([slot, line]) => [slots.includes(slot) ? slot : nearest(slot), line[which]]);
  return { ...meme, words: { ...meme.words, ...Object.fromEntries(said) } };
}

/**
 * Puts what he typed into the meme as it is by now. `began` is the meme he typed it on. When the layout
 * changed since, that one goes to the new layout too, with his lines and without. So each place says what
 * was there, what he makes of it and what is there now. Where he and somebody else both changed it, his
 * words are on the picture and `theirs` has the others.
 */
export function typeInto(meme: Meme, lines: Lines, began: Meme = meme): { meme: Meme; theirs: Record<string, string> } {
  const here = (each: Meme) => (each.layout === meme.layout ? each : relayout(each, meme.layout)).words;
  const [was, his] = [here(withLines(began, lines, "base")), here(withLines(began, lines))];
  const words = { ...meme.words };
  const theirs: Record<string, string> = {};
  for (const slot of slotsOf(meme.layout)) {
    const [before, mine, now] = [was[slot] ?? "", his[slot] ?? "", words[slot] ?? ""];
    if (mine === before || mine === now) continue;
    if (now !== before) theirs[slot] = now;
    words[slot] = mine;
  }
  return { meme: { ...meme, words }, theirs };
}

/** Stands where words will go, until he writes them. */
export const HINTS: Readonly<Record<string, string>> = { top: "Top line", bottom: "Bottom line", head: "Heading", words: "Your words" };

/** The same meme with something to read in the empty places, for a picture he hasn't written on yet. */
export const withHints = (meme: Meme): Meme => (wordsOf(meme) ? meme : { ...meme, words: { ...HINTS } });

/** What it says, for a screen reader and for a list. */
export const wordsOf = ({ layout, words }: Pick<Meme, "layout" | "words">): string => slotsOf(layout).map((slot) => words[slot]?.trim()).filter(Boolean).join(" / ");

/** What its cut is called, and so its file. Counted in whole characters, because the studio refuses half an emoji. */
export const nameOf = (meme: Pick<Meme, "layout" | "words">): string => [...wordsOf(meme).replace(/\s+/g, " ")].slice(0, 60).join("").trim() || "Untitled";
