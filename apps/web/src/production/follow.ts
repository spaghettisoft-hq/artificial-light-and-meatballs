import type { PrevisSpec } from "../protocol";
import type { Reader } from "../store/reader";
import { markOf } from "../story/keyframes";
import { beatsOf, type Shot, shotsOf, timesOf } from "../story/read";
import { chainIn, staleStill, stillOf } from "./chain";
import { isDrawing } from "./drawn-by";
import { mayLeave } from "./lineage";
import type { Materials, Role } from "./models/models";
import { coveredBeats, frameOf, materialsOf } from "./read";

/** A stretch of time, in seconds. */
export type Stretch = { from: number; to: number };

/**
 * The scene as it was filmed in 3D, while that is the shot as it is now. A move that he drew on a still goes before it,
 * unless the scene is shown in 3D. It is only for work on this computer. What may go to somebody else is `previsFor`.
 */
export function stagingOf(store: Reader, shot: Shot): { assetId: string; spec: PrevisSpec } | undefined {
  const { previs } = store.get("scene", shot.data.sceneId)?.data ?? {};
  if (!previs?.assetId || previs.mark !== markOf(previs.spec)) return undefined;
  if (previs.mode !== "previs-3d" && coveredBeats(store, shot).some(({ data }) => data.move)) return undefined;
  const clip = store.get("asset", previs.assetId)?.data;
  return clip?.media === "video" && clip.origin === "render" && clip.rights !== "blocked" ? { assetId: previs.assetId, spec: previs.spec } : undefined;
}

/** The same, when a model outside may follow it, because nothing in it has to stay here. */
export function previsFor(store: Reader, shot: Shot): string | undefined {
  const { assetId } = stagingOf(store, shot) ?? {};
  return mayLeave(store, assetId, { isCleared: true }) ? assetId : undefined;
}

/** When each line of a shot is, from the start of the shot. The last one goes on until the shot is over. */
export function beatTimes(store: Reader, shot: Shot): ReadonlyMap<string, Stretch> {
  const { beats } = timesOf(store, shot.projectId ?? "");
  const fps = store.get("project", shot.projectId)?.data.fps ?? 24;
  const spans = coveredBeats(store, shot).flatMap(({ id }) => {
    const span = beats.get(id);
    return span ? [{ id, ...span }] : [];
  });
  const [first] = spans;
  if (!first) return new Map();
  return new Map(spans.map(({ id, at, frames }, index) => [id, { from: (at - first.at) / fps, to: ((spans[index + 1]?.at ?? at + frames) - first.at) / fps }]));
}

/** Which part of the clip of its scene a shot is. Nothing when it is all of it. */
export function partOfScene(store: Reader, shot: Shot): Stretch | undefined {
  const scene = store.get("scene", shot.data.sceneId);
  const { beats, scenes } = timesOf(store, shot.projectId ?? "");
  const spans = coveredBeats(store, shot).flatMap(({ id }) => beats.get(id) ?? []);
  const [whole, first, last] = [scenes.get(shot.data.sceneId), spans[0], spans.at(-1)];
  if (!scene || !whole || !first || !last || beatsOf(store, scene).length === coveredBeats(store, shot).length) return undefined;
  const fps = store.get("project", shot.projectId)?.data.fps ?? 24;
  return { from: (first.at - whole.at) / fps, to: (last.at + last.frames - whole.at) / fps };
}

/**
 * A picture that shows how a shot looks, when it may go out. A frame in 3D doesn't, because it says nothing about how anything
 * looks, and neither does a still that was drawn from another shot in 3D than the scene has now.
 */
export function goodStill(store: Reader, id: string | undefined): string | undefined {
  const asset = store.get("asset", id)?.data;
  if (asset?.media !== "image" || asset.origin === "render" || !mayLeave(store, id, { isCleared: false })) return undefined;
  const isOld = store.list("take").some((take) => {
    const shot = take.data.assetId === id ? store.get("shot", take.data.shotId) : undefined;
    return shot !== undefined && isDrawing(store, take) && staleStill(store, shot, take) === "staging";
  });
  return isOld ? undefined : id;
}

/** The still of each line of a shot, in their order. A line without one of its own that may go out has none. */
export function stillsByBeat(store: Reader, shot: Shot): ReadonlyMap<string, string> {
  return new Map(coveredBeats(store, shot).flatMap(({ id, data }, index) => {
    const still = goodStill(store, index === 0 ? frameOf(store, shot)?.id : data.frameAssetId);
    return still ? [[id, still] as const] : [];
  }));
}

/** The still of the shot that comes right after this one in the same scene, when both were drawn from the shot in 3D as it is now. There this one ends. */
function nextStill(store: Reader, shot: Shot): string | undefined {
  const scene = store.get("scene", shot.data.sceneId);
  if (!scene) return undefined;
  const all = shotsOf(store, scene);
  const next = all[all.findIndex(({ id }) => id === shot.id) + 1];
  const beats = beatsOf(store, scene);
  const last = beats.findLastIndex(({ id }) => shot.data.beatIds.includes(id));
  if (!next || last < 0 || !next.data.beatIds.includes(beats[last + 1]?.id ?? "")) return undefined;
  const [here, there] = [shot, next].map((one) => {
    const still = stillOf(store, one);
    return still && chainIn(still.data.recipe)?.keyframe && staleStill(store, one, still) !== "staging" ? still.data.assetId : undefined;
  });
  return here && goodStill(store, there);
}

/**
 * All that a clip can be made from. With the shot in 3D, a model that follows clips gets that and the stills of its lines.
 * One that only knows a first and a last picture gets the stills where the shot starts and where it ends.
 */
export function clipMaterials(store: Reader, shot: Shot): Materials {
  const materials = materialsOf(store, shot);
  const start = goodStill(store, materials.start);
  const previs = previsFor(store, shot);
  if (!previs) return { ...materials, start };
  const stills = [...stillsByBeat(store, shot).values()].filter((id) => id !== start);
  const end = nextStill(store, shot) ?? stills.at(-1);
  return { ...materials, start, previs, ...(stills.length > 0 && { stills }), ...(start && end && end !== start && { end }) };
}

/** How a prompt calls each file, for a model that is told about them by number. The first and the last picture have no number. */
export function tagsOf(files: readonly { id: string; role: Role | undefined }[]): ReadonlyMap<string, string> {
  const count = { image: 0, video: 0 };
  return new Map(files.flatMap(({ id, role }): [string, string][] => {
    if (role === "image_references") return [[id, `@image${++count.image}`]];
    if (role === "video_references") return [[id, `@video${++count.video}`]];
    if (role === "start_image") return [[id, "the first frame"]];
    return role === "end_image" ? [[id, "the last frame"]] : [];
  }));
}
