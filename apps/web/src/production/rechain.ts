import { startWork } from "../crew/jobs";
import { newId } from "../protocol";
import type { Store } from "../store";
import { isLocked, type Scene, type Shot, shotsOf } from "../story/read";
import { bookingFor } from "./booking";
import { staleStill, stillOf } from "./chain";
import { castShots, suggestShots } from "./shots";
import { canDrawShot, drawable, drawingsFor } from "./stills";

export const APPROVED = "This scene is approved. Set it to Revise to draw its stills again.";

/**
 * Draws these stills for nothing, in the order of the film, each after the ones it follows. When the first one of their set
 * isn't there it comes along, because the others are drawn from it. Each is a new take, and the one before stays. False
 * when nothing was asked for, and then the director hears why.
 */
export function rechain(store: Store, shotIds: readonly string[]): boolean {
  const asked = shotIds.flatMap((id) => store.get("shot", id) ?? []);
  const projectId = asked[0]?.projectId;
  if (!projectId || bookingFor(store, projectId).get().busy) return false;
  if (asked.some((shot) => isLocked(store.get("scene", shot.data.sceneId)))) {
    store.say(APPROVED);
    return false;
  }
  const { shots: ready, why } = drawable(store, projectId, asked.filter((shot) => canDrawShot(store, shot)));
  if (why) store.say(why);
  if (ready.length === 0) return false;
  const shots = (): Shot[] => ready.flatMap(({ id }) => store.get("shot", id) ?? []);
  // The studio checks everybody who is in a shot, so they have to be in it.
  castShots(store, shots());
  // One he went back to stands in the way of the new one.
  const held = shots().filter(({ data }) => data.pickedTakeId);
  if (held.length > 0) store.change("Draw it again", (tx) => held.forEach(({ id }) => tx.patch("shot", id, { pickedTakeId: null })));
  for (const drawing of drawingsFor(store, projectId, shots(), shots().map(() => newId()))) startWork(store, "draw", projectId, drawing);
  return true;
}

/** Draws whatever a scene has no still of, or an old one. With nothing missing, all of them once more. */
export function drawStills(store: Store, scene: Scene): boolean {
  if (!isLocked(scene) && shotsOf(store, scene).length === 0) suggestShots(store, [scene]);
  const shots = shotsOf(store, scene);
  const missing = shots.filter((shot) => {
    const still = stillOf(store, shot);
    return !still || staleStill(store, shot, still) !== undefined;
  });
  return rechain(store, (missing.length > 0 ? missing : shots).map(({ id }) => id));
}
