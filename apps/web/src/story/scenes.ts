import type { Film } from "../film";
import type { DataOf, PatchOf } from "../protocol";
import type { Store, Transaction } from "../store";
import { join, newBeat } from "./beats";
import { rankAt, ranksAt } from "./order";
import { type Beat, beatsOf, isLocked, type Scene, scenesOf, type Shot, shotsOf, timesOf } from "./read";

type SceneData = DataOf<"scene">;
export type SceneStatus = SceneData["status"];

const FIRST_RANK = "a0";

const ordersOf = (items: readonly { data: { order: string } }[]) => items.map(({ data }) => data.order);

export const newScene = (order: string, data: Partial<SceneData> = {}): SceneData => ({
  title: "",
  status: "open",
  action: "",
  sound: "",
  order,
  ...data,
});

/** A scene with one empty line, ready to type in. */
export function addScene(store: Store, projectId: string, index: number, line: Partial<DataOf<"beat">> = {}, scene: Partial<SceneData> = {}): { sceneId: string; beatId: string } {
  const order = rankAt(ordersOf(scenesOf(store, projectId)), index);
  const made = { sceneId: "", beatId: "" };
  store.change("Add scene", (tx) => {
    made.sceneId = tx.create("scene", { projectId, data: newScene(order, scene) });
    made.beatId = tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId: made.sceneId, order: FIRST_RANK }, line) });
  });
  return made;
}

export function moveScene(store: Store, id: string, to: number): void {
  const scene = store.get("scene", id);
  if (!scene?.projectId) return;
  const others = scenesOf(store, scene.projectId).filter((each) => each.id !== id);
  store.change("Move scene", (tx) => tx.patch("scene", id, { order: rankAt(ordersOf(others), to) }));
}

/** Puts scenes side by side at `to`, counted among the ones that stay. */
export function moveScenes(store: Store, ids: readonly string[], to: number): void {
  const projectId = store.get("scene", ids[0])?.projectId;
  if (!projectId) return;
  const others = scenesOf(store, projectId).filter((each) => !ids.includes(each.id));
  const orders = ranksAt(ordersOf(others), to, ids.length);
  store.change(`Move ${ids.length} scenes`, (tx) => {
    ids.forEach((id, index) => {
      const order = orders[index];
      if (order !== undefined) tx.patch("scene", id, { order });
    });
  });
}

/** Everything from line `index` on becomes the next scene. The picture and the film's timing stay as they were. */
export function splitScene(store: Store, id: string, index: number): { sceneId: string; beatId: string } | null {
  const scene = store.get("scene", id);
  if (!scene?.projectId || isLocked(scene)) return null;
  const { projectId } = scene;
  const scenes = scenesOf(store, projectId);
  const order = rankAt(ordersOf(scenes), scenes.findIndex((each) => each.id === id) + 1);
  const beats = beatsOf(store, scene);
  const moving = beats.slice(index);
  const kept = framesOf(store, projectId, beats.slice(0, index));
  const { status, frameAssetId, setId, source, minFrames, outfits } = scene.data;
  // An imported range has to have something in it, so a split at either edge leaves it whole on one side.
  const cutAt = source && Math.min(source.end, source.start + kept);
  const [before, after] =
    source && cutAt !== undefined
      ? [cutAt > source.start ? { ...source, end: cutAt } : null, cutAt < source.end ? { ...source, start: cutAt } : null]
      : [undefined, undefined];
  const made = { sceneId: "", beatId: moving[0]?.id ?? "" };
  store.change("Split scene", (tx) => {
    made.sceneId = tx.create("scene", {
      projectId,
      data: newScene(order, {
        status,
        ...(frameAssetId && { frameAssetId }),
        ...(setId && { setId }),
        // Nobody changes clothes because a scene got cut in two.
        ...(outfits && { outfits }),
        ...(after && { source: after }),
        ...(minFrames !== undefined && { minFrames: Math.max(0, minFrames - kept) }),
      }),
    });
    const patch: PatchOf<"scene"> = {};
    if (before !== undefined) patch.source = before;
    if (minFrames !== undefined) patch.minFrames = null;
    tx.patch("scene", id, patch);
    if (moving.length === 0) {
      made.beatId = tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId: made.sceneId, order: FIRST_RANK }) });
    }
    const moved = new Set(moving.map((beat) => beat.id));
    for (const beat of moving) tx.patch("beat", beat.id, { sceneId: made.sceneId });
    for (const shot of shotsOf(store, scene)) splitShot(tx, shot, moved, made.sceneId);
    retarget(store, tx, projectId, ({ beatId }) => beatId !== undefined && moved.has(beatId), made.sceneId);
  });
  return made;
}

/**
 * A shot follows its lines. One that covers both halves becomes two. A take cannot start halfway, so
 * the second half has no take until it gets its own.
 */
function splitShot(tx: Transaction, shot: Shot, moved: ReadonlySet<string>, sceneId: string): void {
  const going = shot.data.beatIds.filter((id) => moved.has(id));
  if (going.length === 0) return;
  if (going.length === shot.data.beatIds.length) {
    tx.patch("shot", shot.id, { sceneId });
    return;
  }
  const { pickedTakeId: _, ...data } = shot.data;
  tx.patch("shot", shot.id, { beatIds: data.beatIds.filter((id) => !moved.has(id)) });
  tx.create("shot", { projectId: shot.projectId, data: { ...data, sceneId, beatIds: going } });
}

/** Why two scenes cannot become one, in words for the screen. Null when they can. */
export function whyApart(store: Store, first: Scene, second: Scene): string | null {
  const locked = [first, second].find(isLocked);
  if (locked) return `${locked.data.title ? `“${locked.data.title}”` : "A scene here"} is approved. Set it to Revise to join it.`;
  const a = first.data.source;
  const b = second.data.source;
  const isOnePiece = a !== undefined && b !== undefined && a.cutId === b.cutId && a.end === b.start;
  // A scene holds one piece of an imported film. Lines with a picture of their own do not need it.
  const needsItsPiece = !second.data.frameAssetId && beatsOf(store, second).some(({ data }) => !data.frameAssetId);
  if (b && !isOnePiece && needsItsPiece && (a || beatsOf(store, first).length > 0)) return "These scenes play different parts of an imported film, so they stay apart.";
  return null;
}

/** Joins a scene to the one before it. Every word stays, and a line keeps the picture it had. A line without one takes the scene's. */
export function mergeScenes(store: Store, firstId: string, secondId: string): boolean {
  const first = store.get("scene", firstId);
  const second = store.get("scene", secondId);
  if (!first?.projectId || !second || whyApart(store, first, second)) return false;
  const { projectId } = first;
  const a = first.data;
  const b = second.data;
  const beats = beatsOf(store, first);
  const moving = beatsOf(store, second);
  const orders = ranksAt(ordersOf(beats), beats.length, moving.length);
  const shots = shotsOf(store, first);
  const movingShots = shotsOf(store, second);
  const shotOrders = ranksAt(ordersOf(shots), shots.length, movingShots.length);
  const { scenes: spans } = timesOf(store, projectId);
  const [lead] = moving;
  // A hold at the end of the first scene becomes the silence before the next line, so nothing after it moves.
  // A scene with nothing in it only seems to have a length.
  const hasLength = beats.length > 0 || a.minFrames !== undefined || a.source !== undefined;
  const hold = hasLength ? (spans.get(firstId)?.frames ?? 0) - framesOf(store, projectId, beats) : 0;

  store.change("Join scenes", (tx) => {
    const patch: PatchOf<"scene"> = {
      title: a.title === b.title ? a.title : join(a.title, b.title, " / "),
      action: join(a.action, b.action, "\n"),
      sound: join(a.sound, b.sound, " · "),
    };
    if (a.status === "revise" || b.status === "revise") patch.status = "revise";
    if (!a.frameAssetId && b.frameAssetId && beats.length === 0) patch.frameAssetId = b.frameAssetId;
    if (!a.setId && b.setId) patch.setId = b.setId;
    if (b.outfits) patch.outfits = { ...b.outfits, ...a.outfits };
    if (a.source && b.source && a.source.cutId === b.source.cutId && a.source.end === b.source.start) {
      patch.source = { ...a.source, end: b.source.end };
    } else if (!a.source && b.source && beats.length === 0) {
      patch.source = b.source;
    }
    if (b.minFrames !== undefined || (a.minFrames !== undefined && !lead)) {
      patch.minFrames = (spans.get(firstId)?.frames ?? 0) + (spans.get(secondId)?.frames ?? 0);
    } else if (a.minFrames !== undefined) {
      patch.minFrames = null;
    }
    tx.patch("scene", firstId, patch);
    moving.forEach((beat, index) => {
      const order = orders[index];
      if (order === undefined) return;
      const isShared = b.frameAssetId === (a.frameAssetId ?? patch.frameAssetId);
      const picture = isShared || beat.data.frameAssetId ? undefined : b.frameAssetId;
      const gapFrames = beat === lead ? beat.data.gapFrames + hold : beat.data.gapFrames;
      tx.patch("beat", beat.id, { sceneId: firstId, order, gapFrames, ...(picture && { frameAssetId: picture }) });
    });
    movingShots.forEach((shot, index) => {
      const order = shotOrders[index];
      if (order !== undefined) tx.patch("shot", shot.id, { sceneId: firstId, order });
    });
    retarget(store, tx, projectId, ({ sceneId }) => sceneId === secondId, firstId);
    tx.delete(secondId);
  });
  return true;
}

export function duplicateScenes(store: Store, ids: readonly string[]): string[] {
  const chosen = ids.flatMap((id) => store.get("scene", id) ?? []);
  const projectId = chosen[0]?.projectId;
  if (!projectId) return [];
  const scenes = scenesOf(store, projectId);
  const last = scenes.findLastIndex((scene) => ids.includes(scene.id));
  const orders = ranksAt(ordersOf(scenes), last + 1, chosen.length);
  const inOrder = scenes.filter((scene) => ids.includes(scene.id));
  const made: string[] = [];
  store.change(chosen.length > 1 ? `Duplicate ${chosen.length} scenes` : "Duplicate scene", (tx) => {
    inOrder.forEach((scene, index) => {
      const order = orders[index];
      if (order === undefined) return;
      const sceneId = tx.create("scene", { projectId, data: { ...scene.data, order, status: "open" } });
      made.push(sceneId);
      const copies = new Map<string, string>();
      for (const beat of beatsOf(store, scene)) copies.set(beat.id, tx.create("beat", { projectId, data: { ...beat.data, sceneId } }));
      for (const shot of shotsOf(store, scene)) {
        const { pickedTakeId: _, ...data } = shot.data;
        const beatIds = data.beatIds.flatMap((id) => copies.get(id) ?? []);
        tx.create("shot", { projectId, data: { ...data, sceneId, beatIds } });
      }
    });
  });
  return made;
}

/** Deletes what is not approved, with its lines and shots, and returns what it left alone. */
export function deleteScenes(store: Store, ids: readonly string[]): Scene[] {
  const chosen = ids.flatMap((id) => store.get("scene", id) ?? []);
  const going = chosen.filter((scene) => !isLocked(scene));
  store.change(going.length > 1 ? `Delete ${going.length} scenes` : "Delete scene", (tx) => {
    for (const scene of going) {
      for (const beat of beatsOf(store, scene)) tx.delete(beat.id);
      for (const shot of shotsOf(store, scene)) tx.delete(shot.id);
      tx.delete(scene.id);
    }
  });
  return chosen.filter(isLocked);
}

const VERB: Record<SceneStatus, string> = { open: "Open", revise: "Revise", approved: "Approve" };

type Approval = {
  /** The film he is watching, when it may not be the storyboard as it is now, such as an earlier cut. */
  film?: Film | undefined;
  /** Lines whose words change in the same step, so what he heard there was something else. */
  rewritten?: ReadonlySet<string>;
};

/**
 * What approving a scene writes, whichever way he does it. What he saw and heard goes on record with it:
 * the take playing for each shot, the voice on each line, and the brand's own start or end. So nothing made later can change them,
 * and undoing the approval gives them up again. A shot with no take on screen still gets its first one.
 */
export function approve(store: Store, tx: Transaction, scene: Scene, { film, rewritten }: Approval = {}): void {
  if (!isLocked(scene)) {
    const { voices, takes, shotOn } = timesOf(store, scene.projectId ?? "");
    const heard = film && new Set(film.sounds.map(({ assetId }) => assetId));
    for (const beat of beatsOf(store, scene)) {
      const voiceAssetId = voices.get(beat.id);
      if (voiceAssetId && !rewritten?.has(beat.id) && (!heard || heard.has(voiceAssetId))) tx.patch("beat", beat.id, { voiceAssetId });
    }
    const seen = film && takesIn(store, film, scene);
    const shots = shotsOf(store, scene);
    // His own picks are his, whatever he is watching.
    const his = new Set(shots.flatMap(({ id, data }) => (store.get("take", data.pickedTakeId) ? [id] : [])));
    for (const shot of shots) {
      const pickedTakeId = his.has(shot.id) ? undefined : (seen ?? takes).get(shot.id);
      if (!pickedTakeId) continue;
      // A pick goes before a shot without one. Now that both have one, this shot must not take back his lines.
      const beatIds = shot.data.beatIds.filter((id) => !his.has(shotOn.get(id) ?? ""));
      tx.patch("shot", shot.id, { pickedTakeId, beatIds });
    }
  }
  const bookend = isLocked(scene) ? undefined : timesOf(store, scene.projectId ?? "").kits.get(scene.id);
  const isShown = bookend && (!film || film.segments.some(({ sceneId, picture }) => sceneId === scene.id && (picture.type === "card" ? picture.template === "end" : "assetId" in bookend && picture.assetId === bookend.assetId)));
  tx.patch("scene", scene.id, { status: "approved", ...(isShown ? { bookend } : !isLocked(scene) && scene.data.bookend && { bookend: null }) });
}

/** Which take of each shot a film shows in a scene. A cut only knows its files, so a take is known by its file. */
function takesIn(store: Store, { segments }: Film, scene: Scene): Map<string, string> {
  const files = new Set(segments.flatMap(({ sceneId, picture }) => (sceneId === scene.id && picture.type !== "card" ? [picture.assetId] : [])));
  return new Map(store.list("take", scene.projectId).flatMap(({ id, data }) => (data.assetId && files.has(data.assetId) ? [[data.shotId, id] as const] : [])));
}

/** An approved scene only ever goes back to Revise, so the change of mind is on record. */
export function setStatus(store: Store, ids: readonly string[], status: SceneStatus, film?: Film): void {
  const label = ids.length > 1 ? `${VERB[status]} ${ids.length} scenes` : `${VERB[status]} scene`;
  store.change(label, (tx) => {
    for (const id of ids) {
      const scene = store.get("scene", id);
      if (!scene) continue;
      if (status === "approved") approve(store, tx, scene, { film });
      else tx.patch("scene", id, { status: isLocked(scene) && status === "open" ? "revise" : status });
    }
  });
}

type Target = DataOf<"note">["target"];

function retarget(store: Store, tx: Transaction, projectId: string, wanted: (target: Target) => boolean, sceneId: string): void {
  for (const note of store.list("note", projectId)) {
    if (wanted(note.data.target)) tx.patch("note", note.id, { target: { ...note.data.target, sceneId } });
  }
}

function framesOf(store: Store, projectId: string, beats: readonly Beat[]): number {
  const { beats: spans } = timesOf(store, projectId);
  return beats.reduce((sum, beat) => sum + beat.data.gapFrames + (spans.get(beat.id)?.frames ?? 0), 0);
}
