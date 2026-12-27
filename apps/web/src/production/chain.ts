import * as z from "zod/mini";
import { waitsForPick } from "../film";
import type { Recipe } from "../protocol";
import type { Reader } from "../store/reader";
import { isSameMoment, type Keyframe, keyframeAt, markOf, stillFrames } from "../story/keyframes";
import { type Scene, type Shot, shotsOf } from "../story/read";
import { isDrawing, isForDrawing } from "./drawn-by";
import { placeOf, shotsInOrder, type Take, takesOf } from "./read";

/** An earlier still that goes along, who it is there for, and the product when it is there for that. */
const link = z.object({ takeId: z.string(), shows: z.array(z.string()), product: z.optional(z.string()) });
/**
 * What a still of a set follows, in `params.chain` of its recipe. `still` counts from 1 in the order of the film. With a
 * `keyframe` the first of the recipe's pictures is that frame of the 3D clip. `master` is the first still of the set, and
 * `hero` the one that shows whoever isn't in that one. `follows` are only waited for, so no two of a set are drawn at once.
 */
const chain = z.object({
  still: z.int().check(z.positive()),
  keyframe: z.optional(z.object({ frame: z.number(), mark: z.string() })),
  master: z.optional(link),
  hero: z.optional(link),
  follows: z.optional(z.array(z.string())),
});
export type Link = z.infer<typeof link>;
export type Chain = z.infer<typeof chain>;

export const chainIn = ({ params }: Pick<Recipe, "params">): Chain | undefined => chain.safeParse(params.chain).data;
/** The frame of the 3D clip that a still was drawn from. */
export const lockIn = (recipe: Pick<Recipe, "params" | "referenceAssetIds">): string | undefined => (chainIn(recipe)?.keyframe ? recipe.referenceAssetIds[0] : undefined);

const isStaged = (scene: Scene | undefined): boolean => (scene?.data.previs?.keyframeAssetIds?.length ?? 0) > 0;

/**
 * The shots whose stills follow each other, in the order of the film. With frames in 3D it is every such shot in the same
 * place, and without a place those of its scene. Without 3D it is the shots of its scene.
 */
export function chainOf(store: Reader, shot: Shot): readonly Shot[] {
  const scene = store.get("scene", shot.data.sceneId);
  if (!scene) return [shot];
  if (!isStaged(scene)) return shotsOf(store, scene);
  const place = placeOf(store, shot)?.id;
  const isIn = (one: Shot): boolean => (place ? placeOf(store, one)?.id === place && isStaged(store.get("scene", one.data.sceneId)) : one.data.sceneId === scene.id);
  return shotsInOrder(store, scene.projectId ?? "").filter(isIn);
}

/** The place of a still in its set, from 1. */
export const stillNumber = (store: Reader, shot: Shot): number => Math.max(0, chainOf(store, shot).findIndex(({ id }) => id === shot.id)) + 1;

/** When a shot begins, in the clip of its scene. */
function momentOf(store: Reader, scene: Scene, shot: Shot): number {
  const frames = stillFrames(store, scene);
  return (frames.find(({ beatId }) => beatId !== undefined && shot.data.beatIds.includes(beatId)) ?? frames[0])?.frame ?? 0;
}

/** The frame in 3D that a shot begins with, also one that may not go along. */
export function stagedFrame(store: Reader, shot: Shot): Keyframe | undefined {
  const scene = store.get("scene", shot.data.sceneId);
  return scene && keyframeAt(store, scene, momentOf(store, scene, shot));
}

/** The same, when it may go along. With a picture in it that nobody has cleared, it stays here. */
export function keyframeFor(store: Reader, shot: Shot): Keyframe | undefined {
  const keyframe = stagedFrame(store, shot);
  const asset = store.get("asset", keyframe?.assetId)?.data;
  return asset?.media === "image" && asset.rights === "cleared" && !asset.photoOfPerson ? keyframe : undefined;
}

/** The still a shot has: the one he picked, or the newest. Footage over it changes nothing about it. */
export function stillOf(store: Reader, shot: Shot): Take | undefined {
  const stills = takesOf(store, shot).filter((take) => isDrawing(store, take) && ["ready", "picked"].includes(take.data.status));
  return stills.find(({ id }) => id === shot.data.pickedTakeId) ?? stills.findLast((take) => !waitsForPick(take));
}

/** The still of a shot that is on its way. */
export const stillComing = (store: Reader, shot: Shot): Take | undefined => takesOf(store, shot).findLast(({ data }) => data.status === "waiting" && isForDrawing(data));

type Earlier = { shot: Shot; takeId: string };
/**
 * What the still of a shot follows, before anybody has said who is in it. `before` has every earlier one of its set that is
 * there. It can't be drawn yet when it `lacks` its frame in 3D, or the first still of its set.
 */
export type Place = { still: number; keyframe?: Keyframe; master?: Earlier; follows?: string[]; before: readonly Earlier[]; lacks?: "frame" | "first" };

/**
 * Where a still stands in its set. `coming` says which take a shot is about to get, `isUsable` whether the one it has
 * may go along with another drawing, and `together` are the shots that are asked for in the same moment. The master is
 * the still of the very first shot and never another one, or the room would be a different one from there on.
 */
export function placeIn(store: Reader, shot: Shot, coming: (shot: Shot) => string | undefined, isUsable: (shot: Shot, take: Take) => boolean, together: ReadonlySet<string> = new Set()): Place | undefined {
  const all = chainOf(store, shot);
  const at = all.findIndex(({ id }) => id === shot.id);
  const inStages = isStaged(store.get("scene", shot.data.sceneId));
  if (at < 0 || (at === 0 && !inStages)) return undefined;
  const before = all.slice(0, at).flatMap((one): Earlier[] => {
    const still = stillOf(store, one);
    const takeId = coming(one) ?? (still && isUsable(one, still) ? still.id : undefined);
    return takeId === undefined ? [] : [{ shot: one, takeId }];
  });
  const master = before.find((one) => one.shot.id === all[0]?.id);
  const keyframe = keyframeFor(store, shot);
  // A later one that somebody asked for before goes first. Of those asked for together, each waits only for the ones before it.
  const others = all.filter((one, index) => index !== at && (index < at || !together.has(one.id)));
  const follows = others.flatMap((one) => coming(one) ?? []).filter((takeId) => takeId !== master?.takeId);
  const lacks = inStages && !keyframe ? "frame" : at > 0 && !master ? "first" : undefined;
  return { still: at + 1, before, ...(keyframe && { keyframe }), ...(master && { master }), ...(follows.length > 0 && { follows }), ...(lacks && { lacks }) };
}

/** What has changed since a still was drawn. `loose` is one that was drawn without the frame in 3D that it has by now. */
export type Stale = "staging" | "master" | "hero" | "loose";

export function staleStill(store: Reader, shot: Shot, { data: { recipe } }: Take): Stale | undefined {
  const scene = store.get("scene", shot.data.sceneId);
  const then = chainIn(recipe);
  if (!scene) return undefined;
  if (!then) return keyframeFor(store, shot) ? "loose" : undefined;
  const { previs } = scene.data;
  if (previs && then.keyframe) {
    const isSame = then.keyframe.mark === markOf(previs.spec) && isSameMoment(then.keyframe.frame, momentOf(store, scene, shot), previs.spec.shot.fps);
    if (!isSame) return "staging";
  } else if (keyframeFor(store, shot)) return "staging";
  const master = masterOf(store, shot);
  if (master && master.id !== then.master?.takeId) return "master";
  const hero = store.get("shot", store.get("take", then.hero?.takeId)?.data.shotId);
  const shown = hero && stillOf(store, hero);
  return shown && shown.id !== then.hero?.takeId ? "hero" : undefined;
}

/** The first still of its set, when it is there and isn't this one. */
export function masterOf(store: Reader, shot: Shot): Take | undefined {
  const [first] = chainOf(store, shot);
  return first && first.id !== shot.id ? stillOf(store, first) : undefined;
}
