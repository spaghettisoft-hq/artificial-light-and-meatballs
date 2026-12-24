import { useSyncExternalStore } from "react";

/** Something he is told until he has done it once with his own hand. */
function lesson(key: string) {
  const listeners = new Set<() => void>();
  const read = () => {
    try {
      return localStorage.getItem(key) !== null;
    } catch {
      return false;
    }
  };
  let isKnown = read();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    learned: () => {
      if (isKnown) return;
      isKnown = true;
      try {
        localStorage.setItem(key, "1");
      } catch {
        // He is told once more next time.
      }
      for (const listener of [...listeners]) listener();
    },
    useKnows: () => useSyncExternalStore(subscribe, () => isKnown),
  };
}

export const stripLesson = lesson("alm.cut.hands");
export const framingLesson = lesson("alm.cut.framing");
