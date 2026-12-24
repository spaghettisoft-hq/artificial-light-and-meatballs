import type { DataOf, EntityOf, PatchOf } from "../protocol";
import { productAt } from "../products/products";
import type { Store } from "../store";

type Tx = Parameters<Parameters<Store["change"]>[1]>[0];

type Kit = EntityOf<"brand">;

/*
 * A kit's versions are separate entities that name the first one in `productId`, and a project pins one
 * by ID in `brandId`. So a pinned version is never edited. The first change to it makes the next
 * version, and the project stays where it is until the director moves it up.
 */

/** Every version of a kit, newest first. */
export const versionsOf = (store: Store, kit: Kit): Kit[] => productAt(store, kit.id)?.versions ?? [kit];

export const pinnedTo = (store: Store, kitId: string): EntityOf<"project">[] => store.list("project").filter(({ data }) => data.brandId === kitId);

/** The version to write to: this one, or a new one when a project depends on this one. */
export function openForEdit(store: Store, kitId: string, patch: PatchOf<"brand"> = {}, label = "Edit the kit"): string {
  const kit = store.get("brand", kitId);
  if (!kit) return kitId;
  if (pinnedTo(store, kitId).length === 0) {
    if (Object.keys(patch).length > 0) store.change(label, (tx) => tx.patch("brand", kitId, patch));
    return kitId;
  }
  let id = kitId;
  store.change(`Start version ${nextVersion(store, kit)} of ${kit.data.name}`, (tx) => {
    id = editIn(store, tx, kit, patch);
  });
  return id;
}

const nextVersion = (store: Store, kit: Kit): number => (versionsOf(store, kit)[0]?.data.version ?? kit.data.version) + 1;

/** The same as one part of a bigger change. */
export function editIn(store: Store, tx: Tx, kit: Kit, patch: PatchOf<"brand">): string {
  if (pinnedTo(store, kit.id).length === 0) {
    tx.patch("brand", kit.id, patch);
    return kit.id;
  }
  // What the patch takes away is not in the new one at all.
  const all = Object.entries({ ...kit.data, ...patch }).filter(([, value]) => value !== null);
  const data = { ...Object.fromEntries(all), version: nextVersion(store, kit), previousId: kit.id, productId: kit.data.productId ?? kit.id } as DataOf<"brand">;
  return tx.create("brand", { projectId: kit.projectId, data });
}

/** A name belongs to every version. */
export function rename(store: Store, kit: Kit, name: string): void {
  if (!name) return;
  const all = versionsOf(store, kit);
  store.change("Rename the kit", (tx) => {
    for (const { id } of all) tx.patch("brand", id, { name });
  });
}

export function pin(store: Store, projectId: string, kit: Kit): void {
  const title = store.get("project", projectId)?.data.title ?? "a film";
  store.change(`Put ${title} on version ${kit.data.version} of ${kit.data.name}`, (tx) => tx.patch("project", projectId, { brandId: kit.id }));
}
