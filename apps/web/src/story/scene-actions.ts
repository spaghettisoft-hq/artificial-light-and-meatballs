import type { Store } from "../store";
import { type Scene, scenesOf } from "./read";
import { deleteScenes, mergeScenes, type SceneStatus, whyApart } from "./scenes";

/** What the keys, the menus and the selection bar do. Each says something only when it could not do all of it. */

const nameOf = (scene: Scene | undefined) => (scene?.data.title ? `“${scene.data.title}”` : "This scene");

export const STATUS_NAMES: Record<SceneStatus, "Open" | "Revise" | "Approved"> = { open: "Open", revise: "Revise", approved: "Approved" };

export function joinWithNext(store: Store, id: string): void {
  const scene = store.get("scene", id);
  if (!scene?.projectId) return;
  const scenes = scenesOf(store, scene.projectId);
  const next = scenes[scenes.findIndex((each) => each.id === id) + 1];
  if (!next) return;
  const why = whyApart(store, scene, next);
  if (why) store.say(why);
  else mergeScenes(store, id, next.id);
}

export function remove(store: Store, ids: readonly string[]): void {
  const stayed = deleteScenes(store, ids);
  if (stayed.length === 1) store.say(`${nameOf(stayed[0])} is approved, so it stayed.`);
  else if (stayed.length > 1) store.say(`${stayed.length} approved scenes stayed.`);
}
