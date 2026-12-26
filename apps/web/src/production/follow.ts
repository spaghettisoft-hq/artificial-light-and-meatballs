import type { Reader } from "../store/reader";
import { markOf } from "../story/keyframes";
import { beatsOf, type Shot, shotsOf, timesOf } from "../story/read";
import { chainIn, stillOf } from "./chain";
import type { Materials, Role } from "./models/models";
import { coveredBeats, frameOf, materialsOf } from "./read";

/** A stretch of time, in seconds. */
export type Stretch = { from: number; to: number };

/**
 * The scene as it was filmed in 3D, when a model may follow it for this shot: the clip shows the shot as it is now, and
 * nothing in it has to stay here. A move that he drew on a still goes before it, unless the scene is shown in 3D.
 */
export function previsFor(store: Reader, shot: Shot): string | undefined {
  const { previs } = store.get("scene", shot.data.sceneId)?.data ?? {};
  if (!previs?.assetId || previs.mark !== markOf(previs.spec)) return undefined;
  if (previs.mode !== "previs-3d" && coveredBeats(store, shot).some(({ data }) => data.move)) return undefined;
  const clip = store.get("asset", previs.assetId)?.data;
  const mayGo = clip?.media === "video" && clip.origin === "render" && clip.rights === "cleared" && !clip.silentOnly && !clip.photoOfPerson;
  return mayGo ? previs.assetId : undefined;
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

/** The still of each line of a shot, in their order. A line without one of its own has none. A frame in 3D isn't one, because it says nothing about how anything looks. */
export function stillsByBeat(store: Reader, shot: Shot): ReadonlyMap<string, string> {
  const beats = coveredBeats(store, shot);
  const own = (id: string | undefined): string | undefined => {
    const asset = store.get("asset", id)?.data;
    return asset?.media === "image" && asset.origin !== "render" ? id : undefined;
  };
  const start = own(frameOf(store, shot)?.id);
  return new Map(beats.flatMap(({ id, data }, index) => {
    const still = index === 0 ? start : own(data.frameAssetId);
    return still ? [[id, still] as const] : [];
  }));
}

/** The still of the shot that comes right after this one in the same scene, when both were drawn from the same shot in 3D. There this one ends. */
function nextStill(store: Reader, shot: Shot): string | undefined {
  const scene = store.get("scene", shot.data.sceneId);
  const spec = scene?.data.previs?.spec;
  if (!scene || !spec) return undefined;
  const all = shotsOf(store, scene);
  const next = all[all.findIndex(({ id }) => id === shot.id) + 1];
  const beats = beatsOf(store, scene);
  const last = beats.findLastIndex(({ id }) => shot.data.beatIds.includes(id));
  if (!next || last < 0 || !next.data.beatIds.includes(beats[last + 1]?.id ?? "")) return undefined;
  const [here, there] = [shot, next].map((one) => stillOf(store, one)?.data);
  const isStaged = [here, there].every((still) => still !== undefined && chainIn(still.recipe)?.keyframe?.mark === markOf(spec));
  return isStaged ? there?.assetId : undefined;
}

/**
 * All that a clip can be made from. With the shot in 3D, a model that follows clips gets that and the stills of its lines.
 * One that only knows a first and a last picture gets the stills where the shot starts and where it ends.
 */
export function clipMaterials(store: Reader, shot: Shot): Materials {
  const materials = materialsOf(store, shot);
  const previs = previsFor(store, shot);
  if (!previs) return materials;
  const stills = [...stillsByBeat(store, shot).values()].filter((id) => id !== materials.start);
  const end = nextStill(store, shot) ?? stills.at(-1);
  // The plain frame in 3D would only teach a model how the staging looks.
  const start = store.get("asset", materials.start)?.data.origin === "render" ? undefined : materials.start;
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
