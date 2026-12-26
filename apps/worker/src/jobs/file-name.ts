import { shapeOf } from "../../../web/src/cut/family/names.ts";
import type { Preset } from "./preset.ts";
import type { Production } from "./production.ts";

/**
 * What the director would call a file: "The Window, 30 seconds, 9x16, captions.mp4". A wide film doesn't say its
 * shape, and neither does a whole one its length. A Short says which one it is: "The Window, Short 2, 9x16.mp4".
 */
export function fileName({ project, cut, film }: Pick<Production, "project" | "cut" | "film">, words: readonly string[], ending: string, shape = shapeOf(film)?.replace(":", "x")): string {
  const seconds = cut?.data.targetFrames && Math.round(cut.data.targetFrames / film.fps);
  // The name may end in its shape, and that is said once.
  const short = cut?.data.clip && cut.data.name.replace(/, \d+:\d+$/u, "").trim();
  const parts = [project.data.title.trim() || "Untitled", ...(short ? [short] : []), ...(seconds ? [`${seconds} seconds`] : []), ...(shape && shape !== "16x9" ? [shape] : []), ...words];
  return `${safeStem(parts.join(", "))}.${ending}`;
}

/**
 * `stem` as every system can keep it, because a film made on a Mac may be saved or unpacked on Windows. The desktop app
 * does the same to what it downloads, in `downloads.rs`.
 */
export function safeStem(stem: string): string {
  const safe = stem
    .replaceAll(/[<>:"|?*\\/]|\p{Cc}/gu, "-")
    // A dot in front hides a file, and Windows drops dots and spaces from the end by itself.
    .replace(/^[.\s]+/u, "")
    .replace(/[.\s]+$/u, "");
  if (!safe) return "Untitled";
  // Windows takes these for a device, such as the printer, whatever comes after the first dot.
  return /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])\s*(?:\.|$)/iu.test(safe) ? `_${safe}` : safe;
}

/** Only the master in the film's own shape says what it is. Every other file is the one to send out. */
export function filmName(production: Production, { quality, shape, burnCaptions }: Preset): string {
  const words = [...(quality === "master" && !shape ? ["master"] : []), ...(burnCaptions ? ["captions"] : [])];
  return fileName(production, words, "mp4", shape);
}
