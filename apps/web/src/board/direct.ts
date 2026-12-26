import { coveredBeats } from "../production/read";
import { suggestShots } from "../production/shots";
import { leaveCard } from "../project/stage-flight";
import { go, here, hrefTo, moveTo } from "../shell/router";
import type { Store } from "../store";
import { beatsOf, cardWords, isLocked, type Scene, type Shot, shotsOf } from "../story/read";
import type { MenuItem } from "../ui";

/** Words on a black card have no camera. */
export const canDirect = (store: Store, scene: Scene): boolean => cardWords(store, scene) === undefined;

/** The shots of a scene a camera can move in. A move belongs to a line, so one without a line has none. */
export const shotsToDirect = (store: Store, scene: Scene): Shot[] => shotsOf(store, scene).filter((shot) => coveredBeats(store, shot).length > 0);

/** The one on screen for this line, or else the first. */
export function shotToDirect(store: Store, scene: Scene, beatId?: string): Shot | undefined {
  const shots = shotsToDirect(store, scene);
  return shots.find(({ data }) => beatId !== undefined && data.beatIds.includes(beatId)) ?? shots[0];
}

/**
 * Opens the camera of a scene beside the stage, as Produce does. A scene without shots gets them first, unless it is
 * approved: that one stays exactly as it is.
 */
export function directScene(store: Store, scene: Scene): void {
  const place = here();
  if (place.kind !== "project" || !canDirect(store, scene)) return;
  const beatNow = place.at.beat;
  if (shotsOf(store, scene).length === 0) {
    if (isLocked(scene)) return store.say("This scene is approved. Set it to Revise to direct its camera.");
    if (beatsOf(store, scene).length > 0) suggestShots(store, [scene]);
  }
  const shot = shotToDirect(store, scene, beatNow);
  if (!shot) return store.say(beatsOf(store, scene).length === 0 ? "Give this scene a line first. The camera moves during a line." : "The shots of this scene have no line. Choose one for them in Shots, and the camera moves during it.");
  const beats = coveredBeats(store, shot);
  const beat = beats.some(({ id }) => id === beatNow) ? beatNow : beats[0]?.id;
  const step = { scene: scene.id, beat, shot: shot.id, open: "direct" };
  if (place.at.open) return moveTo(step);
  // From the wall it grows out of its card, as when a scene opens.
  moveTo({ scene: scene.id, beat });
  requestAnimationFrame(() => {
    leaveCard(scene.id);
    go(hrefTo(step));
  });
}

/** For a scene's menu. */
export const directItems = (store: Store, scene: Scene): MenuItem[] =>
  canDirect(store, scene) ? [{ id: "direct", label: "Direct camera", keys: "d", onSelect: () => directScene(store, scene) }] : [];
