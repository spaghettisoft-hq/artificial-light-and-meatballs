import type { Move } from "../film";
import type { Box } from "../protocol";
import type { Reader } from "../store/reader";
import { beatsOf, type Scene, scenesOf, timesOf } from "../story/read";
import { fit } from "./boxes";

const ALL: Box = { x: 0, y: 0, w: 1, h: 1 };
/** How much of the picture the first and the second scene start and end on. Each is closer than the one before it. */
const SIZES = [[0.8, 0.66], [0.56, 0.42]] as const;

/** A box of this size around a point, and inside of the picture. */
const around = ({ x, y }: { x: number; y: number }, size: number): Box => fit({ x: x - size / 2, y: y - size / 2, w: size, h: size });

/**
 * How the camera sees a picture that is lent to the scene after it, so that it isn't the same frame again. `aim` is
 * where it went in the scene the picture is from. The lines of a scene share one move, and each has its part of it.
 */
export function standInMoves(aim: Box | undefined, index: number, lines: number): Move[] {
  const { x, y, w, h } = aim ?? ALL;
  const at = { x: x + w / 2, y: y + h / 2 };
  const [from, to] = SIZES[index % SIZES.length] ?? SIZES[0];
  const step = (part: number): Box => around(at, from + ((to - from) * part) / Math.max(1, lines));
  return Array.from({ length: lines }, (_, line) => ({ from: step(line), to: step(line + 1) }));
}

/** The picture that a film has to lend, and where the camera went in it: the one of its first scene. */
export function pictureToLend(store: Reader, projectId: string): { frameAssetId: string; aim: Box | undefined } | undefined {
  const [scene] = scenesOf(store, projectId);
  if (!scene) return undefined;
  const beats = beatsOf(store, scene);
  const frameAssetId = scene.data.frameAssetId ?? beats.find(({ data }) => data.frameAssetId)?.data.frameAssetId;
  return frameAssetId ? { frameAssetId, aim: beats.findLast(({ data }) => data.move)?.data.move?.to } : undefined;
}

/**
 * Whether a scene only has the picture of another one, lent to it so that the rough cut plays. No field says so: a
 * picture of its own, a drawing or a take makes it a scene like any other. The picture is the one's that was there
 * first, wherever the director moves it.
 */
export function isStandIn(store: Reader, scene: Scene): boolean {
  const { frameAssetId } = scene.data;
  const projectId = scene.projectId ?? "";
  if (!frameAssetId || timesOf(store, projectId).opensOn.has(scene.id)) return false;
  const added = addedLater(store, projectId);
  const sharing = scenesOf(store, projectId).filter((one) => one.data.frameAssetId === frameAssetId || beatsOf(store, one).some(({ data }) => data.frameAssetId === frameAssetId));
  // Ids sort by when they were made.
  const [first] = sharing.toSorted((a, b) => Number(added.has(a.id)) - Number(added.has(b.id)) || (a.id < b.id ? -1 : 1));
  return first !== undefined && first.id !== scene.id;
}

/**
 * The scenes that writers added to a film that was there. Their ids go by that of their job, which in the onboarding
 * has the time of the film itself, so they would sort before the scene that they came after.
 */
const addedLater = (store: Reader, projectId: string): ReadonlySet<unknown> =>
  new Set(store.list("job", projectId).flatMap(({ data: { type, input, result } }) => (type === "write" && input.from === "film" && Array.isArray(result?.sceneIds) ? result.sceneIds : [])));
