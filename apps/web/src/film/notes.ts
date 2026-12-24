import type { DataOf } from "../protocol";
import type { Film, Span } from "./film";
import { clampFrame, locate, sceneAt } from "./locate";
import type { Box } from "./types";

export type NoteTarget = DataOf<"note">["target"];

/** How much of the film a note is about. */
export type Scope = "frame" | "line" | "scene";

export type NotePlace = { frame: number; scope: Scope; region?: Box | undefined; range?: Span | undefined };

type Where = {
  /** The film of this project that is not a cut. A cut carries its own id. */
  liveId: string;
  /** Whether a scene of the film is a scene of the project. A cut can hold parts that are not. */
  isScene: (id: string) => boolean;
};

/**
 * What a note on this frame points at. On a cut it counts frames from the start of the cut. On the
 * live film it counts from the start of its line, or of its scene between lines, so the note stays
 * on its moment while the film around it changes.
 */
export function targetAt(film: Film, { frame, scope, region, range }: NotePlace, { liveId, isScene }: Where): NoteTarget {
  const span = range ?? spanAt(film, frame, scope);
  const at = span?.at ?? clampFrame(film, frame);
  const place = locate(film, at);
  const sceneId = place.scene && isScene(place.scene.id) ? place.scene.id : undefined;
  const length = span && { end: span.frames };
  const pointed = !span && region ? { region } : {};
  const scene = sceneId ? { sceneId } : {};
  if (film.id !== liveId) {
    return { cutId: film.id, start: at, ...scene, ...(length && { end: at + length.end }), ...pointed };
  }
  const { beat, beatOffset = -1, shot } = place;
  const isOnLine = beat !== undefined && beatOffset >= 0 && scope !== "scene" && !range;
  // In no scene, such as on the brand's ending, it counts from the start of the film.
  const home = isOnLine ? beat : sceneId ? place.scene : undefined;
  const start = at - (home?.at ?? 0);
  return {
    ...scene,
    ...(isOnLine && { beatId: beat.id, ...(shot && { shotId: shot.id }) }),
    start,
    ...(length && { end: start + length.end }),
    ...pointed,
  };
}

function spanAt(film: Film, frame: number, scope: Scope): Span | undefined {
  const { beat, beatOffset = -1, scene } = locate(film, frame);
  const found = scope === "line" ? (beatOffset >= 0 ? beat : undefined) : scope === "scene" ? scene : undefined;
  return found && { at: found.at, frames: found.frames };
}

/** The frame a note is on in this film. Undefined when it is about the whole film, or another one. */
export function noteFrame(film: Film, target: NoteTarget, liveId: string): number | undefined {
  const { cutId, sceneId, beatId, shotId, start } = target;
  if (cutId || film.id !== liveId) {
    return cutId === film.id && start !== undefined ? clampFrame(film, start) : undefined;
  }
  const home =
    film.beats.find(({ id }) => id === beatId) ??
    film.shots.find(({ id }) => id === shotId) ??
    film.scenes.find(({ id }) => id === sceneId);
  // What it was about is gone, so it has no place to be.
  if (!home && (sceneId || beatId || shotId)) return undefined;
  if (!home && start === undefined) return undefined;
  return clampFrame(film, (home?.at ?? 0) + (start ?? 0));
}

/** The scene a verdict is about. A scene that has only just begun is not the one he is judging. */
export function sceneInMind(film: Film, frame: number, playing: boolean): Film["scenes"][number] | undefined {
  const scene = sceneAt(film, frame);
  const isNew = playing && scene !== undefined && frame - scene.at < film.fps / 2;
  return (isNew && film.scenes[film.scenes.indexOf(scene) - 1]) || scene;
}
