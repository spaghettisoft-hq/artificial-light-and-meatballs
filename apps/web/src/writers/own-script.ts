import { startWork } from "../crew/jobs";
import type { Store } from "../store";
import { parseScript } from "../story/parse";
import { beatsOf, isLocked, scenesOf, shotsOf } from "../story/read";

/** Fewer speeches are an idea with an example in it. */
const SPEECHES = 3;
/** Fewer lines are at home in one scene. */
const LONG_SCENE = 8;

/** Whether it could be the script itself. An idea with a conversation in it looks the same, so this only offers him the choice. */
export function isScript(idea: string | undefined): boolean {
  if (!idea?.includes("\n")) return false;
  return parseScript(idea).flatMap(({ beats }) => beats.filter(({ speaker }) => speaker)).length >= SPEECHES;
}

/** A whole script in one scene that nobody has drawn, shot or tried other lines in yet. */
export function isOneLongScene(store: Store, projectId: string): boolean {
  const [scene, second] = scenesOf(store, projectId);
  if (!scene || second || isLocked(scene) || scene.data.frameAssetId || scene.data.source || shotsOf(store, scene).length > 0) return false;
  const beats = beatsOf(store, scene);
  if (beats.some(({ data }) => data.frameAssetId || data.alternates.length > 0)) return false;
  return beats.flatMap(({ data }) => data.line.split("\n").filter((line) => line.trim())).length >= LONG_SCENE;
}

/** His own words become scenes. The studio decides where to cut, and never what anybody says. */
export function breakIntoScenes(store: Store, projectId: string, from: "idea" | "script"): void {
  startWork(store, "write", projectId, { from });
}
