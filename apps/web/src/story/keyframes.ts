import { isOnScreen } from "../film";
import { previsMark, type PrevisSpec } from "../protocol";
import type { Reader } from "../store/reader";
import { beatsOf, type Scene, timesOf } from "./read";

export const MOST_FRAMES = 3600;
const MOST_STILLS = 100;

/** How long a scene is now, as a shot in 3D can be. */
export const framesOf = (store: Reader, scene: Scene): number => Math.min(MOST_FRAMES, Math.max(1, timesOf(store, scene.projectId ?? "").scenes.get(scene.id)?.frames ?? 1));

/** The first frame of each line in the clip of its scene. A scene without a line has its own first one. */
export function stillFrames(store: Reader, scene: Scene): { beatId?: string; frame: number }[] {
  const times = timesOf(store, scene.projectId ?? "");
  const [start, frames] = [times.scenes.get(scene.id)?.at ?? 0, framesOf(store, scene)];
  const beats = beatsOf(store, scene).filter(({ data }) => !isOnScreen(data)).slice(0, MOST_STILLS);
  if (beats.length === 0) return [{ frame: 0 }];
  return beats.map(({ id }) => ({ beatId: id, frame: Math.min(frames - 1, Math.max(0, (times.beats.get(id)?.at ?? start) - start)) }));
}

const marks = new WeakMap<PrevisSpec, string>();

/** Every card asks for this after every change, and a spec that is there never changes. */
export function markOf(spec: PrevisSpec): string {
  const mark = marks.get(spec) ?? previsMark(spec);
  marks.set(spec, mark);
  return mark;
}

/** A frame that was kept of the 3D clip, and which shot it shows. */
export type Keyframe = { assetId: string; frame: number; mark: string };

/** How far a line may have moved, in seconds, until the frame that was kept for it is of another moment. */
const NEAR = 0.5;
export const isSameMoment = (one: number, other: number, fps: number): boolean => Math.abs(one - other) <= NEAR * fps;

/** The frame that was kept for a moment of the scene, whatever became of the shot since. */
export function keyframeAt(store: Reader, scene: Scene, frame: number): Keyframe | undefined {
  const { spec, mark, keyframeFrames = [], keyframeAssetIds = [] } = scene.data.previs ?? {};
  if (!spec) return undefined;
  const near = keyframeFrames.map((at, index) => ({ at, assetId: keyframeAssetIds[index] })).filter(({ at }) => isSameMoment(at, frame, spec.shot.fps));
  const [best] = near.sort((a, b) => Math.abs(a.at - frame) - Math.abs(b.at - frame));
  return best?.assetId && store.get("asset", best.assetId) ? { assetId: best.assetId, frame: best.at, mark: mark ?? markOf(spec) } : undefined;
}
