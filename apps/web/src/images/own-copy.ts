import type { Store } from "../store";

const LONGEST_MS = 10_000;

/**
 * A project only uses its own files and the studio's, and the studio only its own. A picture from another
 * project gets an asset of its own here, with the same bytes and the same rights. It says what it was made from, so whatever holds the first
 * one back holds this one too: the people in its shot, and what is in a film's own `sources`. Nothing is
 * sent, because the studio has the bytes. Null when it couldn't be done, and then he has been told.
 *
 * What the whole studio has is used as it is, so it can't carry `sources`. `bringIn` makes a new file of it.
 */
export async function ownCopy(store: Store, projectId: string | null, id: string, sources: readonly string[] = []): Promise<string | null> {
  const asset = store.get("asset", id);
  if (!asset) return null;
  if (!asset.projectId || asset.projectId === projectId) return id;
  const { sha256, bytes, name, mime, workspace, rights, silentOnly } = asset.data;
  try {
    const copy = await store.api.adopt({ sha256, bytes, name, mime, workspace, rights, silentOnly, ...(projectId && { projectId }), madeFrom: [id, ...sources] });
    await arrival(store, copy);
    return copy;
  } catch (error) {
    store.say(error instanceof Error && error.name === "RequestError" ? error.message : "That file is in another project, and it takes the studio to bring it here. Try again when it is back.");
    return null;
  }
}

function arrival(store: Store, id: string): Promise<void> {
  if (store.get("asset", id)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, LONGEST_MS);
    const stop = store.subscribe(() => store.get("asset", id) && done());
  });
}
