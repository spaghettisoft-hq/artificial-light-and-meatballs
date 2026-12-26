import { useSyncExternalStore } from "react";
import { ratioOf } from "../projects/film-facts";
import { useSelect } from "../store";
import { keepLocal, readLocal } from "../store/local";

const KEY = "alm.safe-zone";
export const TALL = 9 / 16;

/** Which part of a phone an app covers with its own things, as shares of the tall picture. Each app has other sizes, so this has room for the largest. */
export const COVERED = { top: 0.14, right: 0.15, bottom: 0.35 } as const;

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** It is how this device shows the film, and never a part of it. So it is nowhere in the project, and undo knows nothing of it. */
export const isGuideOn = (): boolean => readLocal(KEY) === "on";
export function toggleGuide(): void {
  keepLocal(KEY, isGuideOn() ? null : "on");
  for (const notify of [...listeners]) notify();
}

export const useGuide = (): boolean => useSyncExternalStore(subscribe, isGuideOn);

/** How much of the width a tall picture has in this film. All of it when the film is as tall already: nothing is cropped, and an app still covers a part. */
export function useTallShare(projectId: string): number | undefined {
  return useSelect((store) => {
    const project = store.get("project", projectId);
    return project && Math.min(1, TALL / ratioOf(project.data));
  });
}
