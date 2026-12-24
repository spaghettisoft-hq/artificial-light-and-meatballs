import type { EntityOf, Section } from "../../protocol";
import type { Store } from "../../store";

export type Take = EntityOf<"take"> & { data: { assetId: string } };

/** The most that number keys can reach. */
const MOST = 9;

/**
 * Other performances of the shot on screen. A section doesn't say which shot it shows, so its file
 * does. A picture that isn't a take gets the takes that were made for its scene.
 */
export function takesFor(store: Store, projectId: string, section: Section | undefined): Take[] {
  if (!section) return [];
  const ready = store
    .list("take", projectId)
    .filter((take): take is Take => take.data.assetId !== undefined && (take.data.status === "ready" || take.data.status === "picked"));
  const shown = section.type === "card" ? undefined : ready.find(({ data }) => data.assetId === section.assetId)?.data.shotId;
  const inScene = (shotId: string) => section.sceneId !== undefined && store.get("shot", shotId)?.data.sceneId === section.sceneId;
  return ready
    .filter(({ data }) => (shown ? data.shotId === shown : inScene(data.shotId)))
    .sort((a, b) => a.data.shotId.localeCompare(b.data.shotId) || a.data.number - b.data.number)
    .slice(0, MOST);
}
