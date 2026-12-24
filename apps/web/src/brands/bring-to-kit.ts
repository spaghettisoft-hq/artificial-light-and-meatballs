import { bringIn } from "../images/bring-in";
import type { Store } from "../store";

/**
 * Makes a file ready for a kit, which is in no film. A film's own file is copied, and whoever is in its scene
 * still counts for the copy. `onReady` can run a moment later, so it has to look at the kit as it is by then.
 */
export async function bringToKit(store: Store, id: string, onReady: (assetId: string) => void): Promise<void> {
  const brought = await bringIn(store, null, id);
  if (!brought) return;
  if ("id" in brought) onReady(brought.id);
  else void store.uploads.add([brought.file], { projectId: null, ...brought.facts, goal: { to: "library" }, onStored: onReady });
}
