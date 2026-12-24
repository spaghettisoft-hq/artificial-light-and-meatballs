import type { Store } from "./store";

const LONGEST_MS = 10_000;

/** Resolves when something about the store is true, or after ten seconds, because an edit that waits for his decision would hold it up for good. */
export function settled(store: Store, isReady: () => boolean): Promise<void> {
  if (isReady()) return Promise.resolve();
  return new Promise((resolve) => {
    const look = () => isReady() && done();
    const done = () => {
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve();
    };
    const timer = setTimeout(done, LONGEST_MS);
    const stops = [store.subscribe(look), store.uploads.subscribe(look)];
  });
}
