import { useEffect, useState, useSyncExternalStore } from "react";
import type { FilmPlayer } from "../player/player";
import { Talk, type TalkState } from "./talk";

/** The talk for as long as this is on screen. */
export function useTalk(player: FilmPlayer, projectId: string, role: "presenter" | "audience"): Talk | null {
  const [talk, setTalk] = useState<Talk | null>(null);
  useEffect(() => {
    const made = new Talk(player, projectId, role);
    setTalk(made);
    return () => made.close();
  }, [player, projectId, role]);
  return talk;
}

export function useTalkState(talk: Talk): TalkState {
  return useSyncExternalStore(talk.subscribe, talk.getState);
}

/** One fact about the talk. What uses it does not render again for a click. */
export function useTalkFact<K extends keyof TalkState>(talk: Talk, fact: K): TalkState[K] {
  return useSyncExternalStore(talk.subscribe, () => talk.getState()[fact]);
}

/** Keeps the screen on. A Mac that goes to sleep in the middle of a story ends it. */
export function useAwake(active: boolean): void {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return undefined;
    let lock: WakeLockSentinel | undefined;
    let isOver = false;
    const hold = async (): Promise<void> => {
      if (document.visibilityState !== "visible") return;
      const got = await navigator.wakeLock.request("screen").catch(() => undefined);
      if (isOver) void got?.release();
      else lock = got;
    };
    void hold();
    // The browser lets go whenever the page is hidden.
    document.addEventListener("visibilitychange", hold);
    return () => {
      isOver = true;
      document.removeEventListener("visibilitychange", hold);
      void lock?.release();
    };
  }, [active]);
}
