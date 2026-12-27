import { back, type Homography } from "./homography.ts";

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
  /** Nobody could follow it here, or two pins say what can't both be right. However little certainty somebody asks for, this is none. */
  isLost?: boolean;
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

type Placed = Pick<LogoFrame, "frame" | "confidence" | "homography" | "isLost">;

/** Whether anything can be put there at all. A number that isn't one says no, also one that a file has kept as `null`. */
export const isUsable = ({ confidence, homography, isLost }: Omit<Placed, "frame">): boolean =>
  isLost !== true && Number.isFinite(confidence) && confidence > 0 && homography.length === 9 && homography.every((one) => Number.isFinite(one)) && back(homography) !== undefined;

/** The frames in which nobody can be sure enough. Those in which it can't be anywhere are among them, whatever `least` is. */
export const lostIn = (frames: readonly Placed[], least: number): number[] => frames.filter((one) => !isUsable(one) || !(one.confidence >= least)).map(({ frame }) => frame);
