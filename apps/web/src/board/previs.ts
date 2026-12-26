import { castIn } from "../cast/parts";
import { isGoing, startWork, type Work, workOf } from "../crew/jobs";
import { isOnScreen } from "../film";
import { FIGURES } from "../film/figures";
import { type DataOf, type PrevisAsset, type PrevisFraming, type PrevisMotion, type PrevisSpec, type ScenePrevis } from "../protocol";
import type { Store } from "../store";
import { framesOf, markOf, stillFrames } from "../story/keyframes";
import { beatsOf, isLocked, type Scene, shotsOf } from "../story/read";
import { cameraIn } from "./camera";

export const isIn3d = ({ data }: Scene): boolean => data.previs?.mode === "previs-3d";

/** Every side is one that H.264 takes, and small enough to be there in a moment. */
const SIZES: Record<DataOf<"project">["aspect"], [width: number, height: number]> = { "16:9": [1280, 720], "9:16": [720, 1280], "1:1": [960, 960], "4:5": [864, 1080] };
const OUTDOORS = /\b(?:outside|outdoors|street|road|park|garden|yard|porch|beach|sea|forest|woods|field|desert|mountain|roof|parking|sidewalk|alley|river|lake)\b/i;
const MOTIONS: readonly [PrevisMotion, RegExp][] = [["sit", /\b(?:sits?|sitting|seated|sofa|couch)\b/i], ["wave", /\bwav(?:es?|ing)\b/i], ["jump", /\bjump(?:s|ing)?\b/i], ["reach", /\b(?:reach(?:es|ing)?|grabs?|picks? up|takes? the)\b/i], ["walk", /\b(?:walk(?:s|ing)?|strolls?|marches|enters?)\b/i]];
const MOVES: readonly [NonNullable<PrevisFraming["move"]>, RegExp][] = [
  ["pushIn", /\b(?:push(?:es|ing)?[ -]?in|zoom(?:s|ing)?[ -]in|dolly[ -]in|creeps? in)\b/i], ["pullOut", /\b(?:pull(?:s|ing)?[ -]?(?:out|back)|zoom(?:s|ing)?[ -]out|dolly[ -]out)\b/i], ["orbit", /\b(?:orbit(?:s|ing)?|circl(?:es|ing)|arcs?)\b/i],
  ["dollyTrack", /\b(?:track(?:s|ing)?|dolly|follow(?:s|ing)?)\b/i], ["crane", /\b(?:crane|boom|jib|rises)\b/i], ["tilt", /\btilt(?:s|ing)?\b/i], ["pan", /\bpan(?:s|ning)?\b/i],
];
const SIZE_OF = { wide: "WS", full: "WS", medium: "MS", close: "MCU", tight: "CU" } as const;

const found = <T>(text: string, words: readonly (readonly [T, RegExp])[]): T | undefined => words.find(([, pattern]) => pattern.test(text))?.[0];

/**
 * The scene as its words have it, to begin with: whoever is seen in it, on a floor or in a room, and the camera as it is
 * written on the card. He turns the rest.
 */
export function starterSpec(store: Store, scene: Scene): PrevisSpec {
  const project = store.get("project", scene.projectId)?.data;
  const [width, height] = SIZES[project?.aspect ?? "16:9"];
  const beats = beatsOf(store, scene);
  const words = [scene.data.action, ...beats.map(({ data }) => data.action)].join(" ");
  const camera = shotsOf(store, scene)[0]?.data.camera ?? "";
  const cast = castIn(store, beats).map(({ data }) => data.name);
  const heard = beats.flatMap(({ data }) => (data.speaker?.trim() && !isOnScreen(data) ? [data.speaker.trim()] : []));
  const names = [...new Set(cast.length > 0 ? cast : heard)].slice(0, FIGURES.length);
  const people = names.length > 0 ? names : ["Somebody"];
  const motion = found(words, MOTIONS);
  const place = store.get("set", scene.data.setId)?.data;
  const isInside = place?.category === "location" && !OUTDOORS.test(`${place.name} ${place.description}`);
  const assets = people.map((name, index): PrevisAsset => ({
    id: `person-${index + 1}`,
    name,
    // Everybody sits, and only the first one does anything else.
    source: { type: "mannequin", motion: index === 0 || motion === "sit" ? (motion ?? "idle") : "idle", color: FIGURES[index] ?? "" },
    position: [(index - (people.length - 1) / 2) * 1.2, 0, isInside ? -1.5 : 0],
    // Two people talk to each other. More of them, or one alone, are turned to the front.
    ...(people.length === 2 && { place: { facing: `person-${2 - index}` } }),
  }));
  const written = cameraIn(camera).framing;
  const size = written ? SIZE_OF[written] : people.length > 1 ? "WS" : "MS";
  return {
    version: 1,
    shot: { width, height, fps: project?.fps ?? 24, frames: framesOf(store, scene), framing: { subject: "person-1", size, lens: 35, move: found(camera, MOVES) ?? "static" } },
    ...(isInside && { room: { width: 7, depth: 8, height: 2.8, wainscot: { height: 0.95 }, openings: [{ type: "window", wall: "left", at: -1.4, width: 1.5, height: 1.3, sill: 1.1 }, { type: "door", wall: "back", at: 2.2, width: 0.95, height: 2.1 }] } }),
    assets,
  };
}

/** The last time he had this scene filmed, from the moment he asked. */
export const filmingOf = (store: Store, scene: Scene): Work | undefined => workOf(store, "previs", scene.projectId).findLast(({ input }) => input.sceneId === scene.id);

export type PrevisNews =
  | { type: "filming"; fraction: number }
  | { type: "failed"; words: string }
  /** It was never filmed, or it is another shot by now, or the scene has another length. */
  | { type: "new" | "old" | "longer" };

/** What there is to say about the clip of a scene. Nothing when it shows the shot as it is. */
export function previsNews(store: Store, scene: Scene): PrevisNews | undefined {
  const { previs } = scene.data;
  if (!previs) return undefined;
  const mark = markOf(previs.spec);
  const last = filmingOf(store, scene);
  const isThis = last !== undefined && markOf(last.input.spec as PrevisSpec) === mark;
  if (isThis && isGoing(last)) return { type: "filming", fraction: last.progress?.fraction ?? 0 };
  const isFresh = previs.assetId !== undefined && previs.mark === mark;
  if (isThis && last.status === "failed" && !isFresh) return { type: "failed", words: last.error ?? "It couldn’t be filmed." };
  if (!previs.assetId) return { type: "new" };
  if (!isFresh) return { type: "old" };
  return previs.spec.shot.frames === framesOf(store, scene) ? undefined : { type: "longer" };
}

const APPROVED = "This scene is approved. Set it to Revise to change its shot.";

/**
 * Has the worker film a scene as it is, on this computer and for nothing. Whatever was being filmed of it is over. With
 * another `mode` the film goes on showing its stills, and only the frames for them are new.
 */
export function filmIn3d(store: Store, scene: Scene, mode: ScenePrevis["mode"] = "previs-3d"): void {
  const now = store.get("scene", scene.id);
  if (!now || !scene.projectId) return;
  if (isLocked(now)) return store.say(APPROVED);
  const { previs } = now.data;
  const spec = previs?.spec ?? starterSpec(store, now);
  const frames = framesOf(store, now);
  const fitted: PrevisSpec = { ...spec, shot: { ...spec.shot, frames, ...(spec.shot.camera && { camera: spec.shot.camera.filter(({ at }) => at < frames) }) } };
  // One step: showing it in 3D, or how long it is.
  if (previs?.mode !== mode || markOf(fitted) !== markOf(spec)) {
    store.change(previs?.mode === mode ? "Fit the shot to the scene" : "Show it in 3D", (tx) => tx.patch("scene", now.id, { previs: { ...previs, mode, spec: fitted } }));
  }
  const before = filmingOf(store, now);
  if (before && (before.status === "queued" || before.status === "running")) void store.stopJob(before.id).catch(() => undefined);
  const keyframeFrames = [...new Set(stillFrames(store, now).map(({ frame }) => frame))].sort((a, b) => a - b);
  startWork(store, "previs", scene.projectId, { spec: fitted, sceneId: now.id, mode, keyframeFrames });
}

/** Stills or 3D. The other one stays as it was, so going back takes nothing. The first time, there is something to see in a moment. */
export function showAs(store: Store, scene: Scene, mode: ScenePrevis["mode"]): void {
  if (isLocked(scene)) return store.say(APPROVED);
  const { previs } = scene.data;
  if ((previs?.mode ?? "keyframe") === mode) return;
  if (mode === "previs-3d" && !previs?.assetId) return filmIn3d(store, scene);
  if (previs) store.change(mode === "previs-3d" ? "Show it in 3D" : "Show its stills", (tx) => tx.patch("scene", scene.id, { previs: { ...previs, mode } }));
}

/** One step on the shot of a scene. The clip that is there plays on until the next one takes its place. */
function changeSpec(store: Store, scene: Scene, label: string, change: (spec: PrevisSpec) => PrevisSpec): void {
  if (isLocked(store.get("scene", scene.id))) return store.say(APPROVED);
  // As it is now, because a clip may have landed since he took hold of a slider.
  const previs = store.get("scene", scene.id)?.data.previs;
  if (previs) store.change(label, (tx) => tx.patch("scene", scene.id, { previs: { ...previs, spec: change(previs.spec) } }));
}

export const setFraming = (store: Store, scene: Scene, framing: Partial<PrevisFraming>): void =>
  changeSpec(store, scene, "Change the shot", (spec) => ({ ...spec, shot: { ...spec.shot, framing: { ...spec.shot.framing, ...framing } } }));

export function setControl(store: Store, scene: Scene, id: string, value: number | string | boolean): void {
  // The schema of each kind of control says what it takes, and its own input gives nothing else.
  changeSpec(store, scene, "Turn a control", (spec) => ({ ...spec, controls: (spec.controls ?? []).map((one) => (one.id === id ? ({ ...one, value } as typeof one) : one)) }));
}

/** The frames of the clip that belong to a line each, or nothing while they are of another shot or of other times. */
export function stillsIn(store: Store, scene: Scene): { beatId?: string; assetId: string }[] {
  const { previs } = scene.data;
  if (!previs || previsNews(store, scene) !== undefined) return [];
  const { keyframeFrames = [], keyframeAssetIds = [] } = previs;
  const stills = stillFrames(store, scene).map(({ beatId, frame }) => ({ ...(beatId && { beatId }), assetId: keyframeAssetIds[keyframeFrames.indexOf(frame)] }));
  return stills.flatMap(({ assetId, ...one }) => (assetId && store.get("asset", assetId) ? [{ ...one, assetId }] : []));
}

/** Puts them on their lines as stills, all in one step. */
export function putStills(store: Store, scene: Scene): void {
  if (isLocked(store.get("scene", scene.id))) return store.say(APPROVED);
  const stills = stillsIn(store, scene);
  store.change("Put the 3D frames on the lines", (tx) => {
    for (const { beatId, assetId } of stills) {
      if (beatId) tx.patch("beat", beatId, { frameAssetId: assetId });
      else tx.patch("scene", scene.id, { frameAssetId: assetId });
    }
  });
}
