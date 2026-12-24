import { shapeOf } from "../../../web/src/cut/family/names.ts";
import type { Preset } from "./preset.ts";
import type { Production } from "./production.ts";

/**
 * What the director would call a file: "The Window, 30 seconds, 9x16, captions.mp4". A wide film doesn't say its
 * shape, and neither does a whole one its length.
 */
export function fileName({ project, cut, film }: Pick<Production, "project" | "cut" | "film">, words: readonly string[], ending: string, shape = shapeOf(film)?.replace(":", "x")): string {
  const seconds = cut?.data.targetFrames && Math.round(cut.data.targetFrames / film.fps);
  const parts = [project.data.title.trim() || "Untitled", ...(seconds ? [`${seconds} seconds`] : []), ...(shape && shape !== "16x9" ? [shape] : []), ...words];
  // A slash or a colon would break the name where it is saved.
  return `${parts.join(", ").replaceAll(/[/\\:]/gu, "-")}.${ending}`;
}

/** Only the master in the film's own shape says what it is. Every other file is the one to send out. */
export function filmName(production: Production, { quality, shape, burnCaptions }: Preset): string {
  const words = [...(quality === "master" && !shape ? ["master"] : []), ...(burnCaptions ? ["captions"] : [])];
  return fileName(production, words, "mp4", shape);
}
