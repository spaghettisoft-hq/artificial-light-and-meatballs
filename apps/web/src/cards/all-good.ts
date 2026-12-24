import { drawingOf, hasPicture, isOldDrawing, waitsFor } from "../production/drawing";
import { drawingNews, drawingTrouble } from "../production/stills";
import type { Store } from "../store";
import { cardWords, isLocked, type Scene, scenesOf, shotsOf } from "../story/read";
import { setStatus } from "../story/scenes";
import { noteOn } from "./keep";
import { hasSaid } from "./note";
import { wantsPicture } from "./ways";

/** What he can say yes to at once: `ids` are the scenes that are done, and `left` is how many aren't yet. */
export type Good = { ids: string[]; left: number };
const NONE: Good = { ids: [], left: 0 };

/** There is something to look at. Words on a black card are their own picture. */
const canBeSeen = (store: Store, scene: Scene): boolean => hasPicture(store, scene) || cardWords(store, scene) !== undefined;

/** It shows what its words say now, and he has asked for nothing that isn't there. */
function isDone(store: Store, scene: Scene): boolean {
  const note = noteOn(scene.id);
  if (hasSaid(note) || note.left || note.sent || drawingNews(store, scene)?.type === "drawing" || drawingTrouble(store, scene) !== undefined) return false;
  const [shot] = shotsOf(store, scene);
  const drawing = drawingOf(store, scene);
  if (!drawing) return !shot || cardWords(store, scene) !== undefined || waitsFor(store, shot).length === 0;
  return !wantsPicture(store, scene) && !isOldDrawing(store, drawing.shot, drawing.take);
}

/** Nothing before half of the film can be seen, or he would say yes to what isn't there. */
export function goodOf(store: Store, projectId: string): Good {
  const scenes = scenesOf(store, projectId);
  const open = scenes.filter((scene) => !isLocked(scene));
  if (open.length === 0 || scenes.filter((scene) => canBeSeen(store, scene)).length * 2 < scenes.length) return NONE;
  const ids = open.filter((scene) => canBeSeen(store, scene) && isDone(store, scene)).map(({ id }) => id);
  return { ids, left: open.length - ids.length };
}

/** What pressing it does, for Splicey. */
export const SAYS_YES = "Approves every scene that is done, which means that its picture shows what its words say and the director has asked for nothing else";

/** Ready for all of them, in one step, and one sentence about the others. */
export function sayAllGood(store: Store, projectId: string): Good {
  const good = goodOf(store, projectId);
  const { ids, left } = good;
  if (ids.length === 0) return good;
  setStatus(store, ids, "approved");
  if (left > 0) store.say(`${ids.length} ${ids.length === 1 ? "is" : "are"} ready, ${left} still to come.`);
  return good;
}
