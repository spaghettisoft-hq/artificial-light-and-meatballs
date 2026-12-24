import type { Store } from "../store";

/** All of these undo with Cmd+Z, so none of them asks first. */

export const putAway = (store: Store, id: string): void => putAwayAll(store, [id]);

export function putAwayAll(store: Store, ids: readonly string[]): void {
  const title = store.get("project", ids[0])?.data.title;
  const isOne = ids.length === 1;
  store.change(isOne ? "Put away project" : `Put away ${ids.length} projects`, (tx) => {
    for (const id of ids) tx.patch("project", id, { archived: true });
  });
  if (title) store.say(isOne ? `${title} is put away.` : `${ids.length} projects are put away.`);
}

export function remove(store: Store, id: string): void {
  const title = store.get("project", id)?.data.title;
  store.change("Delete project", (tx) => tx.delete(id));
  if (title) store.say(`${title} is deleted.`);
}

export function bringBack(store: Store, id: string): void {
  store.change("Bring back project", (tx) => tx.patch("project", id, { archived: false }));
}
