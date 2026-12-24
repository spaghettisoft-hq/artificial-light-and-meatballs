import type { CSSProperties } from "react";
import type { DataOf } from "../protocol";

type Asset = DataOf<"asset">;

export const mediaUrl = (sha256: string): string => `/media/${sha256}`;

export const downloadUrl = ({ sha256, name, silentOnly, derived }: Asset): string | null => {
  const file = silentOnly ? derived.proxy : sha256;
  return file ? `${mediaUrl(file)}?name=${encodeURIComponent(name)}` : null;
};

/** A small picture, for a tile. */
export function posterOf({ media, sha256, silentOnly, derived }: Asset): string | null {
  if (derived.poster) return mediaUrl(derived.poster);
  return media === "image" && !silentOnly ? mediaUrl(sha256) : null;
}

/** What to look at or listen to at full size. Null while the studio is still taking a clip's sound out. */
export function fullOf({ sha256, silentOnly, derived }: Asset): string | null {
  if (derived.proxy) return mediaUrl(derived.proxy);
  return silentOnly ? null : mediaUrl(sha256);
}

/** The largest still picture of it. A video's own file is no picture. */
export const stillOf = (asset: Asset): string | null => (asset.media === "image" ? fullOf(asset) : null) ?? posterOf(asset);

const FALLBACK = { image: 4 / 3, video: 16 / 9, audio: 16 / 9, document: 4 / 5 } as const;

/** Width over height. */
export const shapeOf = ({ media, width, height }: Asset): number => (width && height ? width / height : FALLBACK[media]);

const COLUMNS = 10;

/** The layout of `derived.strip`, as docs/protocol.md has it: evenly spaced frames, ten to a row. */
export function stripTiles(frames: number, fps: number): number {
  return Math.max(1, Math.min(100, frames, Math.ceil((frames * 2) / fps - 1e-6)));
}

/** Shows the frame that is `fraction` of the way through, as a CSS background. */
export function stripFrame({ derived, frames, fps }: Asset, fraction: number): CSSProperties | null {
  if (!derived.strip || !frames || !fps) return null;
  const tiles = stripTiles(frames, fps);
  const columns = Math.min(COLUMNS, tiles);
  const rows = Math.ceil(tiles / COLUMNS);
  const tile = Math.min(tiles - 1, Math.floor(fraction * tiles));
  const along = (index: number, count: number) => (count > 1 ? `${(index / (count - 1)) * 100}%` : "0%");
  return {
    backgroundImage: `url("${mediaUrl(derived.strip)}")`,
    backgroundSize: `${columns * 100}% ${rows * 100}%`,
    backgroundPosition: `${along(tile % COLUMNS, columns)} ${along(Math.floor(tile / COLUMNS), rows)}`,
  };
}
