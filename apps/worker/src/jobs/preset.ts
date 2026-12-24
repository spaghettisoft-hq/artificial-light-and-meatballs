import type { Look, Quality } from "../../../../engines/cut/section.ts";
import type { Film } from "../../../web/src/film/index.ts";
import { JobError } from "../job.ts";

const SHAPES = { "16x9": [16, 9], "9x16": [9, 16], "1x1": [1, 1], "4x5": [4, 5] } as const;
/** Short side of a review or a changed shape. */
const REVIEW_SIDE = 1080;

export type Preset = {
  quality: Quality;
  /** Left out, the film keeps its own shape. */
  shape?: keyof typeof SHAPES;
  burnCaptions: boolean;
};

/** Reads `review`, `master`, `review-9x16` or `master-1x1+captions`. */
export function parsePreset(text: string): Preset {
  const found = /^(review|master)(?:-(16x9|9x16|1x1|4x5))?(\+captions)?$/.exec(text);
  if (!found) throw new JobError(`ALM doesn't have a "${text}" preset. Use review or master, with -9x16 or -1x1 for another shape.`);
  const [, quality, shape, captions] = found;
  return {
    quality: quality as Quality,
    ...(shape && { shape: shape as keyof typeof SHAPES }),
    burnCaptions: captions !== undefined,
  };
}

export function lookFor({ width, height, fps }: Pick<Film, "width" | "height" | "fps">, { quality, shape }: Preset): Look {
  const [across, down] = shape ? SHAPES[shape] : [width, height];
  const own = Math.min(width, height);
  const side = quality === "review" || shape ? Math.min(own, REVIEW_SIDE) : own;
  const scale = side / Math.min(across, down);
  const even = (value: number): number => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(across), height: even(down), fps, quality };
}

export const PICTURE_FILES = { png: "image/png", jpg: "image/jpeg", pdf: "application/pdf" } as const;
export type PictureFile = keyof typeof PICTURE_FILES;
export type PictureLook = Partial<Pick<Look, "width" | "height">> & { file: PictureFile };

/** Reads `picture`, `picture-1080x1350` for another size, and `picture-pdf` for another kind of file. Nothing for any other preset. */
export function parsePicture(text: string): PictureLook | undefined {
  if (!/^picture(-|$)/.test(text)) return undefined;
  const [match, width, height, file] = /^picture(?:-(\d{2,4})x(\d{2,4}))?(?:-(png|jpg|pdf))?$/.exec(text) ?? [];
  if (!match) throw new JobError(`ALM can't make a "${text}". Ask for something like picture, picture-1080x1350 or picture-1080x1350-pdf.`);
  return { ...(width && height && { width: Number(width), height: Number(height) }), file: file === "jpg" || file === "pdf" ? file : "png" };
}
