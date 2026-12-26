import { useCallback } from "react";
import type { ProjectFilm } from "../player";
import { moveTo } from "../shell/router";
import { useStore } from "../store";
import { makeCut } from "./actions";

/** Makes a cut of the film as it is now, puts it on the table and plays on from the same frame. */
export function useMakeCut(projectFilm: ProjectFilm): () => void {
  const store = useStore();
  return useCallback(() => {
    const id = makeCut(store, projectFilm);
    if (!id) return;
    moveTo({ cut: id });
    projectFilm.player.playFrom(projectFilm.player.frame);
  }, [store, projectFilm]);
}
