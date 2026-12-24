import { useSyncExternalStore } from "react";
import * as z from "zod/mini";
import type { Store } from "../store";
import { isSameLine, keepEarly, type Line } from "./rounds";

/** Each pitch under its own key, so two windows never write over each other's. */
const KEY = "alm.early.";
const lines = z.array(z.object({ id: z.string(), speaker: z.optional(z.string()), text: z.string(), action: z.optional(z.string()), kept: z.boolean() }));
const NONE: readonly Line[] = [];

const early = new Map<string, readonly Line[]>();
const listeners = new Set<() => void>();
let wake: () => void = () => undefined;

function set(pitchId: string, liked: readonly Line[]): void {
  if (liked.length > 0) early.set(pitchId, liked);
  else early.delete(pitchId);
  try {
    if (liked.length > 0) localStorage.setItem(KEY + pitchId, JSON.stringify(liked));
    else localStorage.removeItem(KEY + pitchId);
  } catch {
    // It holds until this page closes.
  }
  for (const notify of [...listeners]) notify();
}

/** Likes a line, or stops liking it, while its writer still owns the card. */
export function likeEarly(pitchId: string, line: Line): void {
  const liked = early.get(pitchId) ?? NONE;
  const rest = liked.filter((one) => !isSameLine(one, line));
  set(pitchId, rest.length < liked.length ? rest : [...liked, line]);
  wake();
}

export const useEarly = (pitchId: string | undefined): readonly Line[] =>
  useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => (pitchId && early.get(pitchId)) || NONE,
  );

/**
 * Keeps those lines the moment each pitch is done, whatever page he is on by then, and after a
 * reload too. Until then the writer would write over them.
 */
export function landEarlyKeeps(store: Store): () => void {
  try {
    for (const key of Object.keys(localStorage).filter((one) => one.startsWith(KEY))) {
      const saved = lines.safeParse(JSON.parse(localStorage.getItem(key) ?? "null"));
      if (saved.success) early.set(key.slice(KEY.length), saved.data);
    }
  } catch {
    // Without storage there is nothing from before.
  }
  wake = () => {
    for (const [pitchId, liked] of [...early]) {
      const pitch = store.get("pitch", pitchId);
      if (!pitch || pitch.data.status === "writing") continue;
      set(pitchId, NONE);
      keepEarly(store, pitchId, liked);
    }
  };
  wake();
  const stop = store.subscribe(() => early.size > 0 && wake());
  return () => {
    stop();
    early.clear();
    wake = () => undefined;
  };
}
