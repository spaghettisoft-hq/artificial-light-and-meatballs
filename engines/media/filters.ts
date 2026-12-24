import type { PictureFacts } from "./probe.ts";
import { rateText } from "./rate.ts";

/**
 * Lays frames on an even grid that starts at zero, so frame n is always at n / fps. The proxy and
 * the render both read through this, so they agree about which frame is which.
 */
export function evenFrames({ fps }: Pick<PictureFacts, "fps">): string {
  return `fps=${rateText(fps)}:start_time=0`;
}

/** Turns phone HDR into ordinary video. Everything else passes through untouched. */
export function toStandardRange({ highDynamicRange }: PictureFacts): string[] {
  return highDynamicRange
    ? ["zscale=t=linear:npl=100", "format=gbrpf32le", "tonemap=hable:desat=0", "zscale=p=bt709:t=bt709:m=bt709:r=tv", "format=yuv420p"]
    : [];
}

/** Colour settings for `scale`, so every output is bt709 whatever came in. */
export function toBt709({ matrix, highDynamicRange }: PictureFacts): string {
  const from = highDynamicRange ? "bt709" : matrix;
  return `in_color_matrix=${from}:out_color_matrix=bt709:out_range=tv`;
}

export const TAG_BT709 = [
  "-color_primaries", "bt709",
  "-color_trc", "bt709",
  "-colorspace", "bt709",
  "-color_range", "tv",
];

/** The largest even size inside a square of `most`, never bigger than the original. */
export function fitInside(width: number, height: number, most: number): { width: number; height: number } {
  const scale = Math.min(1, most / Math.max(width, height));
  const even = (value: number): number => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}
