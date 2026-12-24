import type { Segment } from "./film";
import { clipFrames } from "./timing";
import type { AssetData } from "./types";

/**
 * Splits a clip that asks for more frames than its file has: it plays to the end
 * and then freezes on the last frame. No renderer ever has to guess.
 */
export function holdPastEnd(
  segment: Segment,
  asset: AssetData | undefined,
  fps: number,
): Segment[] {
  const { picture } = segment;
  if (picture.type !== "video" || picture.hold || !asset) return [segment];
  const available = clipFrames(asset, fps);
  if (available === undefined || available < 1) return [segment];
  const left = available - picture.in;
  if (left >= segment.frames) return [segment];
  const last = available - 1;
  if (left <= 0) return [{ ...segment, picture: { ...picture, in: last, hold: true } }];
  return [
    { ...segment, frames: left },
    {
      ...segment,
      id: `${segment.id}/hold`,
      at: segment.at + left,
      frames: segment.frames - left,
      picture: { ...picture, in: last, hold: true },
    },
  ];
}
