import type { EntityOf } from "../protocol";
import type { Store } from "../store";

/** Films he could take a frame from, the last one he worked on first. */
export function filmsFor(store: Store): EntityOf<"project">[] {
  return store
    .list("project")
    .filter(({ id, data }) => (data.type === "commercial" || data.type === "presentation") && (store.list("scene", id).length > 0 || store.list("cut", id).length > 0))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
