import type { DataOf } from "../protocol";
import type { Store } from "../store";
import { rankAt } from "./order";
import { beatsOf, type Scene, type Shot, shotsOf, timesOf } from "./read";

/** A new shot covers the lines no other shot has yet, or the whole scene. */
export function addShot(store: Store, scene: Scene): string | null {
  const data = newShot(store, scene);
  if (!data) return null;
  let id: string | null = null;
  store.change("Add shot", (tx) => {
    id = tx.create("shot", { projectId: scene.projectId, data });
  });
  return id;
}

/** One shot for every scene, as a place to start. */
export function addFirstShots(store: Store, sceneIds: readonly string[]): void {
  store.change("Add a shot for each scene", (tx) => {
    for (const id of sceneIds) {
      const scene = store.get("scene", id);
      const data = scene && newShot(store, scene);
      if (scene && data) tx.create("shot", { projectId: scene.projectId, data });
    }
  });
}

function newShot(store: Store, scene: Scene): DataOf<"shot"> | null {
  const { projectId } = scene;
  if (!projectId) return null;
  const shots = shotsOf(store, scene);
  const covered = new Set(shots.flatMap((shot) => shot.data.beatIds));
  const beats = beatsOf(store, scene);
  const open = beats.filter((beat) => !covered.has(beat.id));
  const beatIds = (open.length > 0 ? open : beats).map((beat) => beat.id);
  return {
    sceneId: scene.id,
    order: rankAt(shots.map((shot) => shot.data.order), shots.length),
    beatIds,
    title: "",
    camera: "",
    prompt: "",
    characterIds: [],
    params: {},
    frames: framesFor(store, projectId, beatIds),
  };
}

/** Turns a line on or off. While the shot is as long as its lines, it stays that way. */
export function toggleBeat(store: Store, shot: Shot, beatId: string): void {
  const scene = store.get("scene", shot.data.sceneId);
  if (!scene || !shot.projectId) return;
  const chosen = new Set(shot.data.beatIds);
  if (!chosen.delete(beatId)) chosen.add(beatId);
  const beatIds = beatsOf(store, scene).flatMap(({ id }) => (chosen.has(id) ? [id] : []));
  const follows = shot.data.frames === framesFor(store, shot.projectId, shot.data.beatIds);
  const frames = follows ? framesFor(store, shot.projectId, beatIds) : shot.data.frames;
  store.change("Change what the shot covers", (tx) => tx.patch("shot", shot.id, { beatIds, frames }));
}

export function moveShot(store: Store, scene: Scene, id: string, to: number): void {
  const others = shotsOf(store, scene).filter((shot) => shot.id !== id);
  store.change("Move shot", (tx) => tx.patch("shot", id, { order: rankAt(others.map((shot) => shot.data.order), to) }));
}

function framesFor(store: Store, projectId: string, beatIds: readonly string[]): number {
  const { beats } = timesOf(store, projectId);
  const frames = beatIds.reduce((sum, id) => sum + (beats.get(id)?.frames ?? 0), 0);
  return frames || (store.get("project", projectId)?.data.fps ?? 24);
}
