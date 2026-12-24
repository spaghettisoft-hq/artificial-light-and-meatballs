import { writeFile } from "node:fs/promises";
import type { Film } from "../../apps/web/src/film/index.ts";
import { cardLookOf } from "../../apps/web/src/player/cards/look.ts";
import { facesOf, fontOf, logoOf, overlaysFor, type RenderTools, sourceOf } from "./render.ts";
import type { Size, StillFile } from "./stage.ts";

export type StillLook = Size & { file: StillFile };

/**
 * Draws the first section of a film as one file, words and all, once everything on it has come in. For a
 * picture that never moves, this is sharper than a frame of a video and takes a fraction of the time.
 * Returns the lines that nobody can read in it.
 */
export async function drawStill(film: Film, { file, ...size }: StillLook, target: string, { stage, fetch, signal }: Pick<RenderTools, "stage" | "fetch"> & { signal: AbortSignal }): Promise<string[]> {
  const [segment] = film.segments;
  if (!segment || segment.picture.type === "video") throw new Error("Only a picture or a card can be drawn as a still.");
  const { picture, frames } = segment;
  const words = cardLookOf(film);
  const [source, logo, font, faces] = await Promise.all([
    sourceOf(film, segment, { fetch }, new Map(), signal),
    logoOf(film, segment, { fetch }),
    fontOf(film, segment, { fetch }),
    facesOf(film, { fetch }),
  ]);
  return stage.use(size, async (easel) => {
    await easel.show({ picture, overlays: overlaysFor(segment, { film }), fps: film.fps, ...(words && { look: words }) }, source, logo, font, faces);
    await writeFile(target, await easel.still(frames - 1, file));
    return easel.unread();
  });
}
