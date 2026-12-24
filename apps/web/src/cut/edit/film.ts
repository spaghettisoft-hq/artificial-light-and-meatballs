import { type Entity, type Film, filmFromCut } from "../../film";
import { linesOf } from "./lines";
import type { Cut } from "./shots";

/**
 * A cut as this room plays it: the same film, with every line on the strip, so the pauses between them
 * can be dragged. Approving a scene locks the storyboard and not the cut, so nothing here is locked.
 */
export function cutRoomFilm(cut: Cut, entities: readonly Entity[]): Film {
  const film = filmFromCut(cut, entities);
  const beats = linesOf(cut.data).flatMap(({ id, at, frames, gap, sceneId = "" }) => {
    const length = Math.min(frames, film.frames - at);
    return length > 0 ? [{ id, sceneId, at, frames: length, gap, line: "" }] : [];
  });
  return { ...film, beats, scenes: film.scenes.map((scene) => ({ ...scene, status: "open" })) };
}
