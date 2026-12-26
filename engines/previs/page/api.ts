import type { PrevisPass, PrevisSpec } from "../../../apps/web/src/protocol/index.ts";
import type { Plan } from "../solver.ts";

/** Everything the page draws, with nothing left to look up. */
export type Shoot = {
  spec: PrevisSpec;
  plan: Plan;
  passes: readonly PrevisPass[];
  /** Where the page gets each picture, by the id of its file. */
  pictures: Readonly<Record<string, string>>;
  /** Where it gets the code that somebody brought along. */
  moduleUrl?: string;
  /** Frames that are kept as pictures too. */
  keyframes: readonly number[];
  /** Whether the graphics card does it. Without one it leaves out what takes long and shows little. */
  isSlow: boolean;
};

/** `h264` is a piece of the finished stream of a pass, `frame` one whole picture of it, and `keyframe` one that is kept. In base64. */
export type Piece = { type: "h264" | "frame"; pass: PrevisPass; data: string } | { type: "keyframe"; frame: number; data: string };

/** What `previs.ts` puts on `window` for the runner to call. */
export type PrevisApi = {
  /** Builds the scene. It takes as long as the code that came along does. */
  open: (shoot: Shoot) => Promise<void>;
  /** Whether this browser can write H.264 by itself. From then on it does. */
  encode: () => Promise<boolean>;
  /** Draws the next frames, for about this long, and hands over what is ready. `next` is where to go on. */
  draw: (ms: number) => Promise<{ next: number; pieces: Piece[] }>;
  /** What the encoders still had. */
  finish: () => Promise<Piece[]>;
};
