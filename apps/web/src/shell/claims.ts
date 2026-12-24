import { useEffect, useSyncExternalStore } from "react";

/*
 * A change that waits for the director is best settled where its field is. A field that shows the choice
 * claims it here, and whatever nobody claims gets a card, so his words are always somewhere.
 */
const claims = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function count(changeId: string, by: number): void {
  const next = (claims.get(changeId) ?? 0) + by;
  if (next > 0) claims.set(changeId, next);
  else claims.delete(changeId);
  version += 1;
  for (const notify of [...listeners]) notify();
}

export function useClaim(changeId: string | null): void {
  useEffect(() => {
    if (changeId === null) return undefined;
    count(changeId, 1);
    return () => count(changeId, -1);
  }, [changeId]);
}

/** Says which changes a field on screen is already showing. */
export function useClaims(): (changeId: string) => boolean {
  useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => version,
  );
  return (changeId) => claims.has(changeId);
}
