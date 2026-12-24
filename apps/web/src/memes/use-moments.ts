import { useEffect, useState } from "react";
import { clipFrames } from "../film/timing";
import { mediaUrl, stripTiles } from "../media/address";
import type { EntityOf } from "../protocol";
import { findMoments, type Moment, movementIn, TILE } from "./moments";

const COLUMNS = 10;
const known = new Map<string, Promise<Moment[]>>();

async function loudness(sha256: string | undefined): Promise<number[]> {
  if (!sha256) return [];
  const file: unknown = await (await fetch(mediaUrl(sha256))).json();
  const values = typeof file === "object" && file !== null && "values" in file ? file.values : [];
  return Array.isArray(values) ? values.map(Number) : [];
}

/** Measured here and not by a model, so it works for a clip that may not leave the studio too. */
async function movement(sha256: string | undefined, tiles: number): Promise<number[]> {
  if (!sha256) return [];
  // `decode()` on an image that isn't on the page can wait forever in WebKit.
  const strip = await createImageBitmap(await (await fetch(mediaUrl(sha256))).blob());
  const columns = Math.min(COLUMNS, tiles);
  const canvas = document.createElement("canvas");
  canvas.width = columns * TILE.width;
  canvas.height = Math.ceil(tiles / COLUMNS) * TILE.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];
  context.drawImage(strip, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const gray = Uint8Array.from({ length: data.length / 4 }, (_, pixel) => ((data[pixel * 4] ?? 0) + 2 * (data[pixel * 4 + 1] ?? 0) + (data[pixel * 4 + 2] ?? 0)) / 4);
  return movementIn(gray, tiles, columns);
}

/** Where something seems to happen in a clip, best first. Null until ALM has measured it. */
export function useMoments(asset: EntityOf<"asset"> | undefined, fps: number): Moment[] | null {
  const [found, setFound] = useState<{ key: string; moments: Moment[] } | null>(null);
  const { strip, peaks } = asset?.data.derived ?? {};
  const frames = asset ? clipFrames(asset.data, fps) : undefined;
  const tiles = asset?.data.frames && asset.data.fps ? stripTiles(asset.data.frames, asset.data.fps) : 0;
  const key = strip && frames ? `${strip}/${fps}` : null;
  useEffect(() => {
    let wanted = true;
    if (!key || !frames) return undefined;
    const looking =
      known.get(key) ??
      Promise.all([loudness(peaks), movement(strip, tiles)])
        .catch((): [number[], number[]] => [[], []])
        .then(([loud, moving]) => findMoments({ frames, fps, loud, moving }));
    known.set(key, looking);
    void looking.then((moments) => wanted && setFound({ key, moments }));
    return () => {
      wanted = false;
    };
  }, [key, strip, peaks, frames, tiles, fps]);
  // Just after he changes the clip, what was found is still about the one before.
  return found && found.key === key ? found.moments : null;
}
