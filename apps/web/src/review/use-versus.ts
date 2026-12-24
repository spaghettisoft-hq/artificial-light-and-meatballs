import { useLayoutEffect, useMemo } from "react";
import { changedScenes, type Film, type SceneChange, sceneAt } from "../film";
import type { ProjectFilm } from "../player";
import { useChangedScenes } from "../player";
import type { EntityOf } from "../protocol";
import { useSelect } from "../store";

export type Versus = {
  before: Film;
  after: Film;
  /** Which scenes differ, in the order of the newer cut. */
  changes: SceneChange[];
  marked: ReadonlySet<string>;
  /** Goes to the next scene that differs, or the one before. */
  jump: (direction: 1 | -1) => void;
};

/** The cut a film is best held up against: the one it was made from, or the one before it. */
export function earlierCut(cuts: readonly EntityOf<"cut">[], cutId: string | undefined): string | undefined {
  const cut = cuts.find(({ id }) => id === cutId);
  if (!cut) return cuts[0]?.id;
  const parent = cuts.find(({ id }) => id === cut.data.parentId);
  return (parent ?? cuts.find(({ data }) => data.number < cut.data.number))?.id;
}

/** Two cuts to look at together. While they are up, they decide what the player shows. */
export function useVersus(projectFilm: ProjectFilm, isOn: boolean, beforeId: string | undefined, afterId: string | undefined): Versus | null {
  const { player } = projectFilm;
  // A film comes back as the same object until something in it changes.
  const inputs = useSelect((store) => [store.list("cut", projectFilm.projectId), store.list("scene", projectFilm.projectId), store.list("beat", projectFilm.projectId), store.list("asset")]);
  const films = useMemo(() => {
    if (!isOn || beforeId === afterId || inputs.length === 0) return null;
    const before = projectFilm.filmFor(beforeId);
    const after = projectFilm.filmFor(afterId);
    return before && after ? { before, after } : null;
  }, [projectFilm, isOn, beforeId, afterId, inputs]);
  const isUp = films !== null;
  useLayoutEffect(() => (isUp ? projectFilm.lend() : undefined), [projectFilm, isUp]);
  const empty = films ?? NOTHING;
  const marked = useChangedScenes(empty.before, empty.after);
  return useMemo(() => {
    if (!films) return null;
    const changes = changedScenes(films.before, films.after);
    const jump = (direction: 1 | -1) => {
      const { frame } = player;
      const here = sceneAt(films.after, frame)?.at ?? frame;
      const stops = changes.flatMap(({ change, after }) => (change !== "same" && after ? [after.at] : []));
      const next = direction > 0 ? stops.find((at) => at > here) : stops.findLast((at) => at < here);
      if (next !== undefined) player.seek(next);
    };
    return { ...films, changes, marked, jump };
  }, [films, marked, player]);
}

const none: Film = {
  id: "", fps: 24, width: 16, height: 9, frames: 0, segments: [], overlays: [], sounds: [], tracks: [], scores: [], activeScoreId: null,
  duckDb: 0, ducks: [], captions: [], cues: [], scenes: [], beats: [], shots: [], media: {},
};
const NOTHING = { before: none, after: none };
