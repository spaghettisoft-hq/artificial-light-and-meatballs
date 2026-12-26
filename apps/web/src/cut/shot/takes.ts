import type { EntityOf, Section } from "../../protocol";
import type { Store } from "../../store";
import { type Shot, shotsOf } from "../../story/read";

export type Take = EntityOf<"take"> & { data: { assetId: string } };

/** The most that number keys can reach. */
const MOST = 9;

/**
 * The shot behind a section: the one its take was made for, or the only one of its scene. A section doesn't say which
 * take it shows, so its file does, and only the takes of the section's own scene count when it has one. Nothing for a
 * card, for a file from the library, or when it could be one of several, because money is spent on the answer.
 */
export function shotFor(store: Store, projectId: string, section: Section | undefined): Shot | undefined {
  if (!section || section.type === "card") return undefined;
  const { assetId, sceneId } = section;
  const made = store.list("take", projectId).filter(({ data }) => data.assetId === assetId && (sceneId === undefined || store.get("shot", data.shotId)?.data.sceneId === sceneId));
  const [shotId, ...others] = new Set(made.map(({ data }) => data.shotId));
  if (shotId !== undefined) return others.length === 0 ? store.get("shot", shotId) : undefined;
  const scene = store.get("scene", sceneId);
  const inScene = scene ? shotsOf(store, scene) : [];
  return inScene.length === 1 ? inScene[0] : undefined;
}

/**
 * Other performances of the shot on screen. A picture that isn't a take gets the takes that were made for its scene.
 * With more than the keys can reach, the newest are here.
 */
export function takesFor(store: Store, projectId: string, section: Section | undefined): Take[] {
  if (!section) return [];
  const ready = store
    .list("take", projectId)
    .filter((take): take is Take => take.data.assetId !== undefined && (take.data.status === "ready" || take.data.status === "picked"));
  const shown = shotFor(store, projectId, section)?.id;
  const inScene = (shotId: string) => section.sceneId !== undefined && store.get("shot", shotId)?.data.sceneId === section.sceneId;
  return ready
    .filter(({ data }) => (shown ? data.shotId === shown : inScene(data.shotId)))
    .sort((a, b) => a.data.shotId.localeCompare(b.data.shotId) || a.data.number - b.data.number)
    .slice(-MOST);
}
