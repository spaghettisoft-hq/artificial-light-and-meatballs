import type { Store, Transaction } from "../store";
import { type Caret, isBlank, newBeat } from "./beats";
import { ranksAt } from "./order";
import type { ParsedBeat, ParsedScene } from "./parse";
import { beatsOf, isLocked, type Scene, scenesOf, shotsOf } from "./read";
import { newScene } from "./scenes";
import { type Speaker, speakerNamed, speakersOf } from "./speakers";

/** Where the caret is. With an `end`, the words chosen between the two are replaced. */
type Spot = { sceneId: string; beatId: string | null; at: number; end?: number };

/** Puts a pasted script in at the caret, as one step. Text on both sides of the caret stays. */
export function insertScript(store: Store, projectId: string, parsed: readonly ParsedScene[], spot: Spot | null): Caret | null {
  const scene = store.get("scene", spot?.sceneId);
  if (scene && isLocked(scene)) return null;
  const speakers = speakersOf(store, projectId);
  // Words before the first heading belong to the scene the caret is in.
  const lead = parsed[0]?.title === null ? parsed[0] : null;
  const after = lead ? parsed.slice(1) : parsed;
  const scenes = scenesOf(store, projectId);
  let last: Caret | null = null;
  // A whole script replaces an empty first scene, not lands under it.
  const spent = scene && !lead && isUntouched(store, scene) ? scene : null;

  const addBeats = (tx: Transaction, sceneId: string, beats: readonly ParsedBeat[], orders: readonly string[]) => {
    beats.forEach((beat, index) => {
      const order = orders[index];
      if (order === undefined) return;
      const id = tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId, order }, dataOf(beat, speakers)) });
      last = { id, field: beat.line || !beat.action ? "line" : "action", at: (beat.line || beat.action).length };
    });
  };

  store.change("Paste script", (tx) => {
    let at = scenes.length;
    if (scene) {
      at = scenes.findIndex(({ id }) => id === scene.id) + 1;
      const beats = beatsOf(store, scene);
      const index = beats.findIndex(({ id }) => id === spot?.beatId);
      const beat = beats[index];
      const orders = beats.map(({ data }) => data.order);
      if (lead) {
        const patch: { action?: string; sound?: string } = {};
        if (lead.action) patch.action = [scene.data.action, lead.action].filter(Boolean).join("\n");
        if (lead.sound) patch.sound = [scene.data.sound, lead.sound].filter(Boolean).join(" · ");
        tx.patch("scene", scene.id, patch);
      }
      const words = [...(lead?.beats ?? [])];
      if (beat && words.length > 0) {
        const { line, action, speaker, characterId } = beat.data;
        const head = line.slice(0, spot?.at ?? line.length).trimEnd();
        const tail = line.slice(spot?.end ?? spot?.at ?? line.length).trimStart();
        if (tail) words.push({ line: tail, action: "", ...(speaker && { speaker }) });
        const [first] = words;
        if (!head && first && (!speaker || !first.speaker)) {
          // The caret was on an empty line, so the first pasted line is that line.
          const person = first.speaker ? dataOf(first, speakers) : { ...(speaker && { speaker }), ...(characterId && { characterId }) };
          const does = [action, first.action].filter(Boolean).join("\n");
          tx.patch("beat", beat.id, { ...dataOf(first, speakers), ...person, action: does, voiceAssetId: null });
          last = { id: beat.id, field: "line", at: first.line.length };
          words.shift();
        } else if (head !== line) {
          tx.patch("beat", beat.id, { line: head, voiceAssetId: null });
        }
      }
      addBeats(tx, scene.id, words, ranksAt(orders, beat ? index + 1 : orders.length, words.length));
    }

    if (spent) {
      for (const beat of beatsOf(store, spent)) tx.delete(beat.id);
      tx.delete(spent.id);
    }
    const incoming = scene ? after : parsed;
    const orders = incoming.length > 0 ? ranksAt(scenes.map(({ data }) => data.order), at, incoming.length) : [];
    incoming.forEach((each, index) => {
      const order = orders[index];
      if (order === undefined) return;
      const { title, action, sound } = each;
      const beats = each.beats.length > 0 ? each.beats : [{ line: "", action: "" }];
      const sceneId = tx.create("scene", { projectId, data: newScene(order, { title: title ?? "", action, sound }) });
      addBeats(tx, sceneId, beats, ranksAt([], 0, beats.length));
    });
  });
  return last;
}

/** Untouched, with nothing to lose. */
function isUntouched(store: Store, scene: Scene): boolean {
  const { title, action, sound, frameAssetId, source, minFrames, setId } = scene.data;
  const hasWork = frameAssetId ?? source ?? minFrames ?? setId ?? shotsOf(store, scene)[0];
  return !title && !action && !sound && hasWork === undefined && beatsOf(store, scene).every(isBlank);
}

function dataOf(beat: ParsedBeat, speakers: readonly Speaker[]) {
  const person = beat.speaker ? speakerNamed(speakers, beat.speaker) : null;
  return {
    line: beat.line,
    action: beat.action,
    ...(person && { speaker: person.name }),
    ...(person?.characterId && { characterId: person.characterId }),
  };
}
