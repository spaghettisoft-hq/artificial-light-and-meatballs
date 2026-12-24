import { castIn } from "../cast/parts";
import { type DataOf, type EntityOf, ranksBetween } from "../protocol";
import type { Store } from "../store";
import { beatsOf, isLocked, type Scene, type Shot, timesOf } from "../story/read";
import { isSaidOnCamera } from "./prompt";
import { cameraOn, coveredBeats, isOurCamera, peopleIn, speakerSeen, type Take } from "./read";

/** A setup longer than this usually wants a cut in it, and costs more than two short ones. */
const LONGEST_SECONDS = 8;

type Beat = EntityOf<"beat">;
type Setup = { beats: Beat[]; frames: number; speaker: string | undefined };

/**
 * Shots for scenes that have none, from their lines. A new speaker gets a new shot, and so does a line that
 * would make the shot too long. A sign goes with whatever it lies over.
 */
export function suggestShots(store: Store, scenes: readonly Scene[]): void {
  store.change("Suggest shots", (tx) => {
    for (const scene of scenes) {
      const setups = setupsFor(store, scene);
      const orders = ranksBetween(null, null, setups.length);
      setups.forEach((setup, index) => tx.create("shot", { projectId: scene.projectId, data: shotFrom(store, scene, setup, orders[index] ?? "a0") }));
    }
  });
}

function setupsFor(store: Store, scene: Scene): Setup[] {
  const { fps } = store.get("project", scene.projectId)?.data ?? { fps: 24 };
  const times = timesOf(store, scene.projectId ?? "");
  const setups: Setup[] = [];
  for (const beat of beatsOf(store, scene)) {
    const frames = times.beats.get(beat.id)?.frames ?? fps;
    const speaker = isSaidOnCamera(beat) ? beat.data.speaker?.trim() : undefined;
    const isSign = beat.data.speaker?.trim().toLowerCase() === "on screen";
    const last = setups.at(-1);
    const cuts = last && ((speaker && last.speaker && speaker !== last.speaker) || last.frames + frames > LONGEST_SECONDS * fps);
    if (last && (isSign || !cuts)) {
      last.beats.push(beat);
      last.frames += frames;
      last.speaker ??= speaker;
    } else {
      setups.push({ beats: [beat], frames, speaker });
    }
  }
  return setups.length > 0 ? setups : [{ beats: [], frames: times.scenes.get(scene.id)?.frames ?? fps, speaker: undefined }];
}

function shotFrom(store: Store, scene: Scene, { beats, frames, speaker }: Setup, order: string): DataOf<"shot"> {
  return {
    sceneId: scene.id,
    order,
    beatIds: beats.map(({ id }) => id),
    title: "",
    camera: cameraOn(speaker),
    prompt: "",
    characterIds: castIn(store, beats).map(({ id }) => id),
    ...(scene.data.setId && { setId: scene.data.setId }),
    params: {},
    frames,
  };
}

/**
 * Writes down who is in these shots. The studio reads it there to check that their likeness may be
 * used, so it has to be right before anything is priced or sent.
 */
export function castShots(store: Store, shots: readonly Shot[]): void {
  const late = shots.flatMap((shot) => {
    const ids = peopleIn(store, shot).map(({ id }) => id);
    return isSame(ids, shot.data.characterIds) ? [] : [{ shot, ids }];
  });
  if (late.length === 0) return;
  store.change("Put the cast in the shot", (tx) => {
    for (const { shot, ids } of late) tx.patch("shot", shot.id, { characterIds: ids });
  });
}

/** Whether the studio has everybody who is in this shot, and so checks every one of them. */
export function isCastKnown(store: Store, { id }: Shot): boolean {
  const [shot, known] = [store.get("shot", id), store.replica.serverCopy(id)];
  return shot !== undefined && known?.kind === "shot" && isSame(peopleIn(store, shot).map((one) => one.id), known.data.characterIds);
}

/** Puts somebody in the picture or takes them out. A speaker who was taken out stays out, and is only heard. */
export function toggleCharacter(store: Store, shot: Shot, characterId: string): void {
  const without = (ids: readonly string[] = []) => ids.filter((id) => id !== characterId);
  const { characterIds, leftOutIds } = shot.data;
  const isIn = peopleIn(store, shot).some(({ id }) => id === characterId);
  const speaks = castIn(store, coveredBeats(store, shot)).some(({ id }) => id === characterId);
  const next = isIn
    ? { characterIds: without(characterIds), leftOutIds: speaks ? [...without(leftOutIds), characterId] : without(leftOutIds) }
    : { characterIds: [...characterIds, characterId], leftOutIds: without(leftOutIds) };
  // Words of his own stay. ALM's would have the camera on somebody who isn't there.
  const isOurs = isOurCamera(store, shot);
  const camera = isOurs ? cameraOn(speakerSeen(store, { ...shot, data: { ...shot.data, ...next } })) : shot.data.camera;
  store.change("Change who is in the shot", (tx) => tx.patch("shot", shot.id, { ...next, camera }));
}

const isSame = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));

/**
 * Puts a take in the film. The one that was there stays, ready to come back. In a Ready scene too: he said yes to
 * its drawing, and this pick is his yes to the take.
 */
export function pickTake(store: Store, shot: Shot, take: Take): void {
  if (shot.data.pickedTakeId === take.id) return;
  store.change(`Pick take ${take.data.number}`, (tx) => {
    const before = store.get("take", shot.data.pickedTakeId);
    if (before && before.id !== take.id && before.data.status === "picked") tx.patch("take", before.id, { status: "ready" });
    tx.patch("take", take.id, { status: "picked", reason: null });
    tx.patch("shot", shot.id, { pickedTakeId: take.id });
  });
}

/** Shows another drawing of a scene. That settles nothing, so footage still takes its place when it comes. */
export function showDrawing(store: Store, shot: Shot, take: Take): void {
  if (isLocked(store.get("scene", shot.data.sceneId))) return;
  store.change("Swap the drawing", (tx) => {
    const before = store.get("take", shot.data.pickedTakeId);
    if (before?.data.status === "picked") tx.patch("take", before.id, { status: "ready" });
    if (take.data.status === "picked") tx.patch("take", take.id, { status: "ready" });
    tx.patch("shot", shot.id, { pickedTakeId: take.id });
  });
}

export function rejectTake(store: Store, shot: Shot, take: Take): void {
  store.change(`Turn down take ${take.data.number}`, (tx) => {
    tx.patch("take", take.id, { status: "rejected" });
    if (shot.data.pickedTakeId === take.id) tx.patch("shot", shot.id, { pickedTakeId: null });
  });
}

export function takeBack(store: Store, take: Take): void {
  store.change(`Bring back take ${take.data.number}`, (tx) => tx.patch("take", take.id, { status: "ready", reason: null }));
}
