import { type DataOf, type PatchOf, ranksBetween } from "../protocol";
import type { Store, Transaction } from "../store";
import { rankAt } from "./order";
import { type Beat, beatsOf, scenesOf, shotsOf, timesOf } from "./read";

type BeatData = DataOf<"beat">;

/** A place to put the caret after a change. */
export type Caret = { id: string; field: string; at: number };

const NEW_LINE = { line: "", action: "", gapFrames: 0, alternates: [] };

/** In a talk, the presenter's click moves on. In a film, the words do. */
export function newBeat(store: Store, projectId: string, place: Pick<BeatData, "sceneId" | "order">, data: Partial<BeatData> = {}): BeatData {
  const type = store.get("project", projectId)?.data.type === "presentation" ? "cue" : "auto";
  return { ...NEW_LINE, advance: { type }, ...place, ...data };
}

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Nothing would be lost if it went away. */
export function isBlank({ data }: Beat): boolean {
  const isTimed = data.advance.type === "frames" || data.gapFrames > 0;
  return !data.line.trim() && !data.action.trim() && !data.speaker && data.alternates.length === 0 && !data.frameAssetId && !isTimed;
}

export function siblings(store: Store, beat: Beat): { beats: readonly Beat[]; index: number } {
  const scene = store.get("scene", beat.data.sceneId);
  const beats = scene ? beatsOf(store, scene) : [];
  return { beats, index: beats.findIndex(({ id }) => id === beat.id) };
}

export function addBeat(store: Store, sceneId: string, index: number, data: Partial<BeatData> = {}): string | null {
  const scene = store.get("scene", sceneId);
  if (!scene?.projectId) return null;
  const { projectId } = scene;
  const order = rankAt(beatsOf(store, scene).map((beat) => beat.data.order), index);
  let id = "";
  store.change("Add line", (tx) => {
    id = tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId, order }, data) });
    // The first line of a scene is said over what was already there.
    if (beatsOf(store, scene).length > 0) return;
    for (const shot of shotsOf(store, scene)) if (shot.data.beatIds.length === 0) tx.patch("shot", shot.id, { beatIds: [id] });
  });
  return id;
}

/** Return in the middle of a line. The rest becomes the next line, by the same speaker. Words chosen up to `end` go. */
export function splitBeat(store: Store, id: string, at: number, end = at): Caret | null {
  const beat = store.get("beat", id);
  if (!beat?.projectId) return null;
  const { projectId, data } = beat;
  const { beats, index } = siblings(store, beat);
  const order = rankAt(beats.map((each) => each.data.order), index + 1);
  const head = data.line.slice(0, at).trimEnd();
  const tail = data.line.slice(end).trimStart();
  const [first, second] = splitAdvance(data.advance, wordsIn(head), wordsIn(tail));
  const { sceneId, speaker, characterId, frameAssetId } = data;
  let next = "";
  store.change("Split line", (tx) => {
    // A voice says the whole line, so neither half can keep it.
    tx.patch("beat", id, { line: head, advance: first, voiceAssetId: null });
    next = tx.create("beat", {
      projectId,
      data: newBeat(store, projectId, { sceneId, order }, {
        line: tail,
        advance: second,
        ...(speaker && { speaker }),
        ...(characterId && { characterId }),
        ...(frameAssetId && { frameAssetId }),
      }),
    });
    swapInShots(store, tx, projectId, id, [id, next]);
  });
  return { id: next, field: "line", at: 0 };
}

function splitAdvance(advance: BeatData["advance"], head: number, tail: number): [BeatData["advance"], BeatData["advance"]] {
  if (advance.type === "cue") return [{ type: "auto" }, advance];
  if (advance.type === "auto") return [advance, advance];
  const first = Math.max(1, Math.min(advance.frames - 1, Math.round((advance.frames * head) / Math.max(1, head + tail))));
  return [{ type: "frames", frames: first }, { type: "frames", frames: Math.max(1, advance.frames - first) }];
}

/** Joins a line to the end of the one above it. Every word, note and alternate comes along. */
export function mergeBeats(store: Store, firstId: string, secondId: string): Caret | null {
  const first = store.get("beat", firstId);
  const second = store.get("beat", secondId);
  if (!first?.projectId || !second) return null;
  const { projectId } = first;
  if (isBlank(second)) {
    removeBeat(store, secondId);
    return { id: firstId, field: "line", at: first.data.line.length };
  }
  if (isBlank(first)) {
    removeBeat(store, firstId);
    return { id: secondId, field: "line", at: 0 };
  }
  const a = first.data;
  const b = second.data;
  const line = join(a.line, b.line, " ");
  store.change("Join lines", (tx) => {
    const patch: PatchOf<"beat"> = {
      line,
      action: join(a.action, b.action, "\n"),
      alternates: [...a.alternates, ...b.alternates],
      advance: joinAdvance(store, first, second),
      voiceAssetId: null,
    };
    const speaker = a.speaker ?? b.speaker;
    const characterId = a.speaker ? a.characterId : b.characterId;
    const frameAssetId = a.frameAssetId ?? b.frameAssetId;
    if (speaker) patch.speaker = speaker;
    if (characterId) patch.characterId = characterId;
    if (frameAssetId) patch.frameAssetId = frameAssetId;
    tx.patch("beat", firstId, patch);
    swapInShots(store, tx, projectId, secondId, [firstId]);
    for (const note of store.list("note", projectId)) {
      if (note.data.target.beatId === secondId) tx.patch("note", note.id, { target: { ...note.data.target, beatId: firstId } });
    }
    tx.delete(secondId);
  });
  return { id: firstId, field: "line", at: line.length - b.line.trimStart().length };
}

/** Two lines that are timed by their words stay that way. A set length on either keeps both as long as they were. */
function joinAdvance(store: Store, a: Beat, b: Beat): BeatData["advance"] {
  if (b.data.advance.type === "cue") return b.data.advance;
  if (a.data.advance.type !== "frames" && b.data.advance.type !== "frames") return { type: "auto" };
  const { beats } = timesOf(store, a.projectId ?? "");
  return { type: "frames", frames: (beats.get(a.id)?.frames ?? 0) + b.data.gapFrames + (beats.get(b.id)?.frames ?? 0) };
}

/** Whether the film waits for him after this line. */
export function setClick(store: Store, id: string, waits: boolean): void {
  store.change(waits ? "Wait for a click" : "Go on by itself", (tx) => tx.patch("beat", id, { advance: { type: waits ? "cue" : "auto" } }));
}

export function removeBeat(store: Store, id: string): void {
  const beat = store.get("beat", id);
  if (!beat?.projectId) return;
  const { projectId } = beat;
  const { beats, index } = siblings(store, beat);
  const before = beats[index - 1];
  store.change("Delete line", (tx) => {
    // The slide keeps its click. Without it, the line above would run on into the next slide.
    if (beat.data.advance.type === "cue" && before?.data.advance.type === "auto") tx.patch("beat", before.id, { advance: beat.data.advance });
    swapInShots(store, tx, projectId, id, []);
    tx.delete(id);
  });
}

/** One step up or down the page. At the edge of a scene it moves into the next one. */
export function moveBeat(store: Store, id: string, by: 1 | -1): boolean {
  const beat = store.get("beat", id);
  if (!beat?.projectId) return false;
  const { beats, index } = siblings(store, beat);
  const others = beats.filter((each) => each.id !== id);
  const to = index + by;
  if (to >= 0 && to < beats.length) {
    store.change("Move line", (tx) => tx.patch("beat", id, { order: rankAt(others.map((each) => each.data.order), to) }));
    return true;
  }
  const scenes = scenesOf(store, beat.projectId);
  const target = scenes[scenes.findIndex((scene) => scene.id === beat.data.sceneId) + by];
  if (!target || target.data.status === "approved") return false;
  const there = beatsOf(store, target).map((each) => each.data.order);
  const order = rankAt(there, by > 0 ? 0 : there.length);
  const last = shotsOf(store, target).at(-1)?.data.order ?? null;
  const shots = store.list("shot", beat.projectId).filter(({ data }) => data.beatIds.includes(id));
  const ranks = ranksBetween(last, null, shots.length);
  store.change("Move line", (tx) => {
    tx.patch("beat", id, { sceneId: target.id, order });
    // A shot of this line alone goes with it. One that covers more stays with the rest.
    shots.forEach((shot, at) => {
      const beatIds = shot.data.beatIds.filter((each) => each !== id);
      tx.patch("shot", shot.id, beatIds.length > 0 ? { beatIds } : { sceneId: target.id, order: ranks[at] ?? shot.data.order });
    });
  });
  return true;
}

/** Shots follow the lines they cover. */
function swapInShots(store: Store, tx: Transaction, projectId: string, old: string, now: readonly string[]): void {
  for (const shot of store.list("shot", projectId)) {
    if (!shot.data.beatIds.includes(old)) continue;
    const beatIds = [...new Set(shot.data.beatIds.flatMap((each) => (each === old ? now : [each])))];
    tx.patch("shot", shot.id, { beatIds });
  }
}

export const join = (a: string, b: string, by: string): string => {
  const first = a.trimEnd();
  const second = b.trimStart();
  return first && second ? `${first}${by}${second}` : first || second;
};
