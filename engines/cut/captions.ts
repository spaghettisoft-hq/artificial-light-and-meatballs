import { buildFilm, type Caption, type Film } from "../../apps/web/src/film/index.ts";
import type { Entity } from "../../apps/web/src/protocol/index.ts";

/** As wide as a caption file's line should be. */
const LINE_LENGTH = 42;
/** A short line stays up at least this long, when nothing follows it sooner. */
const LEAST_SECONDS = 1.2;

/**
 * The words to show under a film. For a cut that holds none of its own, `script` is the script it was
 * made from, and its lines go where that puts them inside each scene.
 */
export function captionsFor(film: Film, script: readonly Entity[] = []): Caption[] {
  const wanted = film.captions.length ? film.captions : fromScenes(film, script);
  const least = Math.round(LEAST_SECONDS * film.fps);
  return wanted.map((caption, index) => {
    // A held line makes way for the next one, and for a sign, which may need the same place.
    const sign = film.overlays.find(({ at }) => at >= caption.at + caption.frames)?.at ?? film.frames;
    const next = Math.min(wanted[index + 1]?.at ?? film.frames, sign);
    const frames = Math.max(caption.frames, Math.min(least, next - caption.at));
    return { ...caption, frames: Math.max(1, Math.min(frames, next - caption.at)) };
  });
}

function fromScenes(film: Film, entities: readonly Entity[]): Caption[] {
  return film.scenes.flatMap((scene) => {
    if (!entities.some(({ id, kind, deleted }) => id === scene.id && kind === "scene" && !deleted)) return [];
    const projectId = entities.find(({ id }) => id === scene.id)?.projectId;
    const alone = buildFilm(entities, { sceneIds: [scene.id], ...(projectId && { projectId }) });
    // The script counts frames at the project's rate, and a cut may have another.
    const inCut = (frame: number): number => Math.round((frame * film.fps) / alone.fps);
    return alone.captions.flatMap(({ at, frames, ...caption }) => {
      const from = inCut(at);
      const to = Math.min(scene.frames, inCut(at + frames));
      return to > from ? [{ ...caption, at: scene.at + from, frames: to - from }] : [];
    });
  });
}

/** Two short lines at most. The film has already cut long ones into pieces. */
function wrap(text: string): string {
  const lines: string[] = [""];
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    const line = lines.at(-1) ?? "";
    if (line && line.length + 1 + word.length > LINE_LENGTH) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines.join("\n");
}

export function toSrt(captions: readonly Caption[], fps: number): string {
  return captions
    .map(({ at, frames, text }, index) => `${index + 1}\n${clock(at, fps, ",")} --> ${clock(at + frames, fps, ",")}\n${wrap(text)}\n`)
    .join("\n");
}

export function toVtt(captions: readonly Caption[], fps: number): string {
  const escaped = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const cues = captions.map(({ at, frames, text }) => `${clock(at, fps, ".")} --> ${clock(at + frames, fps, ".")}\n${escaped(wrap(text))}\n`);
  return ["WEBVTT\n", ...cues].join("\n");
}

function clock(frame: number, fps: number, mark: string): string {
  const total = Math.round((frame * 1000) / fps);
  const pad = (value: number, size = 2): string => String(Math.floor(value)).padStart(size, "0");
  return `${pad(total / 3_600_000)}:${pad((total / 60_000) % 60)}:${pad((total / 1000) % 60)}${mark}${pad(total % 1000, 3)}`;
}
