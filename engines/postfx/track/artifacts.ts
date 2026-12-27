import type { Homography } from "./homography.ts";

/** Light, color and bends are kept for this many places on each side of the thing. */
export const GRID = 9;
/** The matte has this many. */
export const MATTE = 64;

/** Where a logo is in one frame, and what it looks like there. Places are shares of the picture, right and down. */
export type LogoFrame = {
  /** Counted from the start of the clip. */
  frame: number;
  /** How sure it is that all of this is right, from 0 to 1. */
  confidence: number;
  /** From the thing itself, 0 to 1 on each side, to the picture. */
  homography: Homography;
  /** How far off that each place is, because cloth bends: `GRID` rows of right and down. */
  mesh: number[];
  /** How bright each place is, against the frame that the director showed: `GRID` rows. */
  light: number[];
  /** What the thing looks like without its old words: `GRID` rows of red, green and blue. */
  plate: number[];
  /** What is blurred here and wasn't in that frame, as a share of the thing's width. */
  blur: number;
  /** How strong the grain is. */
  grain: number;
  /** Bright where nothing is in front of it: `MATTE` rows of a byte each, as base64. */
  matte: string;
  /** The spots that were followed, and whether they went along. */
  points: { at: [number, number]; isIn: boolean }[];
};

export type LogoTrack = { version: 1; /** Who followed it. */ tracker: string; frames: LogoFrame[] };

/** The frames in which nobody can be sure enough. */
export const lostIn = (frames: readonly Pick<LogoFrame, "frame" | "confidence">[], least: number): number[] => frames.filter(({ confidence }) => confidence < least).map(({ frame }) => frame);
