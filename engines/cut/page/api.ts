import type { CardPicture, StillPicture } from "../../../apps/web/src/film/index.ts";
import type { CardLook } from "../../../apps/web/src/player/cards/look.ts";

/** Something laid over a section, from one of its frames up to, not including, another. */
export type PlacedOverlay = { from: number; to: number } & (
  | { type: "sign"; template: string; text: Record<string, string> }
  | { type: "caption" | "notice"; text: string }
);

/** Everything the browser draws for one section. A clip leaves `picture` out and shows through. */
export type Drawing = {
  picture?: StillPicture | CardPicture;
  /** The file behind the picture. */
  url?: string;
  /** The file of the mark on a card. */
  logoUrl?: string;
  /** The file of the typeface a card asks for. */
  fontUrl?: string;
  /** How the brand sets its words, and the files of its faces. */
  look?: CardLook;
  fonts?: readonly { family: string; url: string }[];
  overlays: readonly PlacedOverlay[];
  fps: number;
};

/** A line of words on a drawing, as another program needs to know it to set it again. Sizes are in pixels. */
export type Words = {
  /** As they break on the picture. */
  lines: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  size: number;
  lineHeight: number;
  /** Six hex digits. */
  color: string;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
  /** Set in the title card's tall letters. */
  isTall: boolean;
  /** The brand's own face it is set in, as `fonts` calls it. */
  family?: string;
  /** The color of the box they stand on, over a clip that plays without it. Six hex digits. */
  ground?: string;
  /** How much smaller they have to be in a font every computer has, to be as wide as here. */
  fit: number;
};

/** What `stage.ts` puts on `window` for the renderer to call. */
export type StageApi = {
  start: () => Promise<void>;
  show: (drawing: Drawing) => Promise<void>;
  draw: (frame: number) => void;
  /** Goes through the first frames and says what each looks like. The same text is the same picture. */
  looks: (count: number) => string[];
  /** Every line of words in the drawing. */
  words: () => Words[];
  /** The lines on a design that nobody can read where they are. */
  unread: () => string[];
  /** Hides the words and leaves everything else where it is. */
  bare: (on: boolean) => void;
  /** Puts up one page for each drawing, each on one of its frames, to print. None puts the usual one back. */
  pages: (drawings: readonly (Drawing & { frame: number })[], paper: { width: string; height: string }) => Promise<void>;
};
