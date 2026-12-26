import { shortMark } from "../protocol";
import type { Reader } from "../store/reader";
import { keyframeAt, markOf, stillFrames } from "../story/keyframes";
import { beatsOf, type Scene, type Shot, shotsOf } from "../story/read";
import { keyframeFor, masterOf, stagedFrame, stillComing, stillNumber, stillOf } from "./chain";
import { isOldDrawing, staleStill, stillRecipe } from "./drawing";
import { hasFootage } from "./standing";

/**
 * A short mark of all that a check before the shoot goes by, so that a page can tell whether what was said still counts.
 * The words and the pictures that a still would be drawn from now are in it, so whatever makes a drawing old changes the
 * mark too: an action, a camera, somebody's clothes, a place or the look.
 */
export function sceneMark(store: Reader, scene: Scene): string {
  const { title, action, frameAssetId, setId, previs } = scene.data;
  const staging = previs && [previs.mode, markOf(previs.spec), previs.mark, previs.assetId, previs.diagnostics];
  const lines = beatsOf(store, scene).map(({ id, data }) => [id, data.speaker, data.characterId, data.line, data.action, data.frameAssetId]);
  const frames = stillFrames(store, scene).map(({ frame }) => keyframeAt(store, scene, frame)?.assetId);
  return shortMark([store.get("project", scene.projectId)?.data.aspect, title, action, frameAssetId, setId, staging, lines, frames, shotsOf(store, scene).map((shot) => shotMark(store, shot))]);
}

function shotMark(store: Reader, shot: Shot): unknown[] {
  const still = stillOf(store, shot);
  const { prompt, params, referenceAssetIds } = stillRecipe(store, shot);
  // Whom ALM knows from another film only shows how somebody is made, and the worker reads no other film.
  const pictures = params.known === true ? referenceAssetIds.slice(0, -1) : referenceAssetIds;
  const { beatIds, characterIds, leftOutIds, setId, camera } = shot.data;
  const drawn = still && [still.id, store.get("asset", still.data.assetId)?.data.rights, staleStill(store, shot, still), isOldDrawing(store, shot, still)];
  return [shot.id, beatIds, characterIds, leftOutIds, setId, camera, shot.data.prompt, prompt, pictures, drawn, stillComing(store, shot)?.id, hasFootage(store, shot), stillNumber(store, shot), masterOf(store, shot)?.id, stagedFrame(store, shot)?.assetId, keyframeFor(store, shot)?.assetId];
}
