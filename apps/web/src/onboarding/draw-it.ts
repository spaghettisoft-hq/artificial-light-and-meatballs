import { startWork } from "../crew/jobs";
import { castShots, suggestShots } from "../production/shots";
import { drawingsFor } from "../production/stills";
import { newId } from "../protocol";
import type { Store } from "../store";
import { beatsOf, type Scene, shotsOf } from "../story/read";

/**
 * Draws a scene that only has the picture of another one. That picture stays up until the drawing is there. Its
 * framing goes, because it was for the other picture, unless the director set it.
 */
export function drawIt(store: Store, scene: Scene): void {
  const { projectId } = scene;
  if (!projectId) return;
  if (shotsOf(store, scene).length === 0) suggestShots(store, [scene]);
  const [shot] = shotsOf(store, scene);
  if (!shot) return;
  castShots(store, [shot]);
  const framed = beatsOf(store, scene).filter(({ data, updatedBy }) => data.move && updatedBy.type === "agent");
  if (framed.length > 0) store.change("Draw it", (tx) => framed.forEach(({ id }) => tx.patch("beat", id, { move: null })));
  for (const drawing of drawingsFor(store, projectId, [shot], [newId()])) startWork(store, "draw", projectId, drawing);
}
