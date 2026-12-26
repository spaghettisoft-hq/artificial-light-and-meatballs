import { useEffect, useSyncExternalStore } from "react";
import { go, projectHref } from "../shell/router";
import { type Store, useSelect, useStore } from "../store";
import { scenesOf } from "../story/read";
import { lastRun } from "./run";

const WATCHED = "alm.run-watched.";
/** The run of each film that he went to watch, on this page. Storage has it for the next one. */
const watched = new Map<string, string | null>();
const listeners = new Set<() => void>();

function watchedRun(projectId: string): string | null {
  const known = watched.get(projectId);
  if (known !== undefined) return known;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(WATCHED + projectId);
  } catch {
    // Then it is offered once more.
  }
  watched.set(projectId, saved);
  return saved;
}

/** The run whose film he went to watch, from the wall or from Home. It is offered once. */
export const useWatchedRun = (projectId: string): string | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => watchedRun(projectId),
  );

function markWatched(projectId: string, runId: string): void {
  watched.set(projectId, runId);
  try {
    localStorage.setItem(WATCHED + projectId, runId);
  } catch {
    // It holds until this page closes.
  }
  for (const listener of [...listeners]) listener();
}

/** Opens the rough cut with its picture large, and plays it from the start. Call it from a press, so the browser allows sound. */
export function watchBoard(store: Store, projectId: string): void {
  const run = lastRun(store, projectId);
  if (run) markWatched(projectId, run.id);
  const [first] = scenesOf(store, projectId);
  go(projectHref(projectId, { ...(first && { scene: first.id, f: 0, open: "scene" }) }, "rough-cut"), { isHere: true });
  void import("../player/project/project-film").then(({ playFilm }) => playFilm(store, projectId));
}

/** Opens a cut in Edit, to review it, and plays it from the start. Call it from a press, too. */
export function watchCut(store: Store, projectId: string, cutId: string): void {
  go(projectHref(projectId, { view: "review", cut: cutId, f: 0 }, "edit"), { isHere: true });
  void import("../player/project/project-film").then(({ playFilm }) => playFilm(store, projectId, cutId));
}

/** While a film is in front of him, what its run made is no news. */
export function useSeesRun(projectId: string): void {
  const store = useStore();
  const at = useSelect((each) => {
    const run = lastRun(each, projectId);
    return run?.state === "done" ? run.at : undefined;
  });
  useEffect(() => {
    if (!at) return undefined;
    const look = () => document.visibilityState === "visible" && store.see(projectId, at);
    look();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [store, projectId, at]);
}
