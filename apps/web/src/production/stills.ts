import type { Wish } from "../cards/note";
import { uncastIn } from "../cast/parts";
import { isGoing, type Work, workOf } from "../crew/jobs";
import { scenePicture } from "../projects/film-facts";
import type { EntityOf } from "../protocol";
import type { Store } from "../store";
import { type Scene, scenesOf, type Shot, shotsOf } from "../story/read";
import { chainOf, stillComing } from "./chain";
import { hasFootage, standingOf } from "./standing";
import { drawingOf, freeDrawings, hasPictureInIt, hasUsableStill, isDrawable, isDrawing, isForDrawing, peopleShown, waitsFor, whyHeld } from "./drawing";
import { coveredBeats, peopleIn, shotsInOrder, type Take, takesOf } from "./read";

/** The free drawings for these shots, with what he asked for a moment ago in mind. */
export const drawingsFor = (store: Store, projectId: string, shots: readonly Shot[], takeIds: readonly string[], note?: Wish | ((shot: Shot) => Wish | undefined)): ReturnType<typeof freeDrawings> =>
  freeDrawings(store, projectId, shots, takeIds, (shot) => comingTake(store, shot), note);

/** The drawing a scene shows, and the one it would swap with: the one before it, or the newest when he went back. */
export function drawingPair(store: Store, scene: Scene): { shot: Shot; other: Take; isNewer: boolean } | undefined {
  const now = drawingOf(store, scene);
  if (!now) return undefined;
  const drawings = takesOf(store, now.shot).filter((take) => isDrawing(store, take) && ["ready", "picked"].includes(take.data.status));
  const at = drawings.findIndex(({ id }) => id === now.take.id);
  const isNewer = at < drawings.length - 1;
  const other = isNewer ? drawings.at(-1) : drawings[at - 1];
  return other && { shot: now.shot, other, isNewer };
}

/** Whether a scene can be drawn: there is something to see, and nothing about its first shot is under way or unclear. */
function canDraw(store: Store, scene: Scene): boolean {
  const [shot] = shotsOf(store, scene);
  if (shot && (askedFor(store, shot) || ["running", "unknown"].includes(standingOf(store, shot).type))) return false;
  return hasPictureInIt(store, scene);
}

/** The same for one shot, also a further one of its scene. One with footage, or with somebody he hasn't said yes to, isn't drawn. */
export function canDrawShot(store: Store, shot: Shot): boolean {
  const scene = store.get("scene", shot.data.sceneId);
  if (!scene || !isDrawable(store, shot.projectId) || !hasPictureInIt(store, scene)) return false;
  return !askedFor(store, shot) && !["running", "unknown"].includes(standingOf(store, shot).type) && !hasFootage(store, shot) && waitsFor(store, shot).length === 0;
}

const isBlocked = ({ data }: EntityOf<"character">): boolean => data.likeness === "blocked";
/** Whether a picture that he put there himself stands for this shot. A drawing would take its place. */
const hasOwnPicture = (store: Store, shot: Shot): boolean =>
  [store.get("scene", shot.data.sceneId)?.data.frameAssetId, ...coveredBeats(store, shot).map(({ data }) => data.frameAssetId)].some((id) => id !== undefined && store.get("asset", id)?.data.origin !== "render");

/**
 * The stills of these that can be drawn now, in the order of the film. Where the first one of a set is missing or blocked it
 * comes along, because the others are drawn from it, unless it can't be drawn by itself or a picture of his own is there.
 * `why` is what is in the way of the first one that has to wait.
 */
export function drawable(store: Store, projectId: string, asked: readonly Shot[]): { shots: Shot[]; why?: string } {
  const coming = (shot: Shot): string | undefined => comingTake(store, shot);
  const ids = new Set(asked.map(({ id }) => id));
  const firsts = asked.flatMap((shot) => chainOf(store, shot).slice(0, 1)).filter((first) =>
    !ids.has(first.id) && !hasUsableStill(store, first) && !stillComing(store, first) && canDrawShot(store, first) && !hasOwnPicture(store, first) && !peopleShown(store, first).some(isBlocked));
  const together = new Set([...ids, ...firsts.map(({ id }) => id)]);
  const all = shotsInOrder(store, projectId).filter(({ id }) => together.has(id));
  // The first ones are first, so whoever follows one that can't be drawn is held as well.
  for (const shot of all) if (whyHeld(store, shot, coming, together) !== undefined) together.delete(shot.id);
  // Drop any automatically added Still 1 whose own continuity group has no surviving requested shot.
  for (const first of firsts) if (!chainOf(store, first).some(({ id }) => ids.has(id) && together.has(id))) together.delete(first.id);
  const why = all.filter(({ id }) => ids.has(id)).map((shot) => whyHeld(store, shot, coming, together)).find(Boolean);
  const isAny = asked.some(({ id }) => together.has(id));
  return { shots: isAny ? all.filter(({ id }) => together.has(id)) : [], ...(why !== undefined && { why }) };
}

const comingTake = (store: Store, shot: Shot): string | undefined => {
  const takeId = askedFor(store, shot)?.input.takeId;
  return typeof takeId === "string" ? takeId : undefined;
};

/** The free drawing of a shot that he asked for and that has not ended. */
const askedFor = (store: Store, { id, projectId }: Shot) => workOf(store, "draw", projectId ?? "").find((work) => isGoing(work) && work.input.shotId === id);

/** The scenes that would get a picture. One with somebody new has its turn once he has said yes to them. */
export const undrawn = (store: Store, projectId: string): Scene[] =>
  isDrawable(store, projectId) ? scenesOf(store, projectId).filter((scene) => canDraw(store, scene) && !scenePicture(store, scene.id) && !shotsOf(store, scene).slice(0, 1).some((shot) => waitsFor(store, shot).length > 0)) : [];

/** Whether a drawing goes on to this scene once it is done. A run can be for some scenes only. */
const goesOnTo = ({ input: { run, sceneIds } }: Work, sceneId: string): boolean => run !== undefined && (!Array.isArray(sceneIds) || sceneIds.includes(sceneId));

/** Whether a scene gets its picture after those that are being drawn now. */
export function isInLine(store: Store, scene: Scene): boolean {
  const projectId = scene.projectId ?? "";
  return !scenePicture(store, scene.id) && workOf(store, "draw", projectId).some((work) => isGoing(work) && goesOnTo(work, scene.id)) && undrawn(store, projectId).some(({ id }) => id === scene.id);
}

/** Whether he may ask for another drawing of a scene. One with footage, or a picture of his own, has something better. */
export const canRedraw = (store: Store, scene: Scene): boolean =>
  isDrawable(store, scene.projectId) && canDraw(store, scene) && (drawingOf(store, scene) !== undefined || !scenePicture(store, scene.id));

/** How the drawing of a scene is going, for a word on its card. */
export function drawingNews(store: Store, scene: Scene): { type: "drawing" | "failed"; words: string } | undefined {
  const [shot] = shotsOf(store, scene);
  const standing = shot && standingOf(store, shot);
  if (shot && standing?.type !== "running" && askedFor(store, shot)) return { type: "drawing", words: "Next in line" };
  // A clip on its way has a place of its own, in Produce.
  if (!standing || standing.type === "idle" || !isForDrawing(standing.take.data)) return undefined;
  if (standing.type === "running") return { type: "drawing", words: standing.message };
  // He stopped it himself, and the line above the wall says so.
  if (store.get("job", standing.take.data.jobId)?.data.status === "cancelled") return undefined;
  // With a picture up, it is Produce that says why the next one failed.
  return standing.type === "failed" && !scenePicture(store, scene.id) ? { type: "failed", words: standing.why } : undefined;
}

/** Why the last drawing he asked for isn't there, also when an older one is up. */
export function drawingTrouble(store: Store, scene: Scene): string | undefined {
  const [shot] = shotsOf(store, scene);
  const last = shot && takesOf(store, shot).at(-1)?.data;
  return last?.status === "failed" && isForDrawing(last) ? last.reason : undefined;
}

/** Whoever is in these shots without a picture, so a model makes up their face. No id means nobody in the cast has that name. */
export function faceless(store: Store, shots: readonly Shot[]): { name: string; id?: string }[] {
  const hasPicture = ({ data }: EntityOf<"character">) => data.referenceAssetIds.some((id) => store.get("asset", id)?.data.media === "image");
  const people = [...new Set(shots.flatMap((shot) => peopleIn(store, shot)))];
  const strangers = uncastIn(store, shots.flatMap((shot) => coveredBeats(store, shot)));
  return [...people.filter((one) => !hasPicture(one)).map(({ id, data }) => ({ id, name: data.name || "Someone" })), ...strangers.map((name) => ({ name }))];
}
