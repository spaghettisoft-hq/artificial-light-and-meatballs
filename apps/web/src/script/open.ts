import { leaveCard } from "../project/stage-flight";
import { go, here, hrefOf, hrefTo, moveTo } from "../shell/router";

/** What a scene shows beside the stage. */
export type Opened = "scene" | "history";

/** Opens a scene on the stage. Its card's picture grows into it, and Back returns to the wall. */
export function openScene(sceneId: string, what: Opened = "scene"): void {
  const place = here();
  if (place.kind !== "project") return;
  if (place.room === "rough-cut") {
    if (place.at.open) {
      moveTo({ scene: sceneId, beat: undefined, open: what });
      return;
    }
    moveTo({ scene: sceneId, beat: undefined });
    // The stage turns to this scene while it is still out of sight. Then it grows out of the card.
    requestAnimationFrame(() => {
      leaveCard(sceneId);
      go(hrefTo({ scene: sceneId, beat: undefined, open: what }));
    });
    return;
  }
  go(hrefOf({ ...place, room: "rough-cut", at: { scene: sceneId, open: what } }));
}

/** The stage shrinks back into the card it came from. */
export function closeScene(): void {
  moveTo({ open: undefined });
}
