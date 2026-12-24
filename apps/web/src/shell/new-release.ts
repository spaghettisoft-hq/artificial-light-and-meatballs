import { isPlayerAtWork } from "../player/at-work";
import type { Store } from "../store";
import { loadInstead } from "./router";

/** Everything he did is on this device then, and the new page goes on with it. */
export async function openNewPage(store: Store, open = () => location.reload()): Promise<void> {
  // A field that saves when he leaves it does so now.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  store.endBurst();
  await store.saved();
  open();
}

/**
 * After a release, the next time he goes to another room or page is a real page load, and that page is the new
 * one. Going there lets go of whatever isn't saved anyway, so nothing more can be lost. It stays a move inside
 * the app when it would cut off a film, what he is saying or a file on its way.
 */
export function followReleases(store: Store, load = (href: string) => location.assign(href)): () => void {
  return loadInstead((href) => {
    const isCutOff = isPlayerAtWork() || document.querySelector('[data-phase="listening"], [data-phase="opening"]') !== null || store.uploads.incoming().length > 0;
    if (!store.isOutdated || !store.durable || isCutOff) return false;
    void openNewPage(store, () => load(href));
    return true;
  });
}
