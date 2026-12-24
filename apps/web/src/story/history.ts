import { type Author, compareRank, type HistoryEntry } from "../protocol";
import type { Store, Transaction } from "../store";
import { newBeat } from "./beats";
import { rankAt } from "./order";
import { beatsOf, isLocked, type Scene } from "./read";
import { approve } from "./scenes";
import { speakerLink, speakerPatch } from "./speakers";

type Value = string | null;

/** One field of one thing, before and after. */
export type FieldChange = {
  kind: "scene" | "beat";
  id: string;
  field: string;
  label: string;
  before: Value;
  after: Value;
  /** Where a deleted line stood among the others. */
  order?: string;
  /** Who a speaker's older name belonged to. It can be a name of its own, such as "Gail (off screen)". */
  characterId?: string;
};

export type Moment = { seq: number; changeId: string; label: string; author: Author; at: string; changes: FieldChange[] };

const SCENE_FIELDS = { title: "Title", status: "Status", action: "Action", sound: "Sound", frameAssetId: "Picture" };
const BEAT_FIELDS = { speaker: "Speaker", line: "Line", action: "Action" };

/** A pause in typing ends a change, so a rewrite arrives as many. Within this long they read as one. */
const SAME_SITTING_MS = 10 * 60_000;

/** Who changed what in a scene, latest first, with lines that have been deleted since. */
export async function sceneHistory(store: Store, scene: Scene): Promise<Moment[]> {
  const { projectId } = scene;
  if (!projectId) return [];
  // Asking what changed since the first change is the one read that includes deleted lines.
  const everything = await store.api.sync({ project: projectId }, 1);
  const here = new Set(beatsOf(store, scene).map((beat) => beat.id));
  for (const entity of everything.entities) {
    if (entity.kind === "beat" && entity.deleted && entity.data.sceneId === scene.id) here.add(entity.id);
  }
  const [own, ...lines] = await Promise.all([scene.id, ...here].map(async (id) => ({ id, entries: await store.api.history(id) })));
  const moments = new Map<string, Moment>();
  const add = (kind: "scene" | "beat", id: string, entries: readonly HistoryEntry[]) => {
    for (const { seq, changeId, label, author, at, before, after } of entries) {
      const moment = moments.get(changeId) ?? { seq, changeId, label, author, at, changes: [] };
      moment.changes.push(...fieldChanges(kind, id, before, after));
      moments.set(changeId, moment);
    }
  };
  add("scene", scene.id, own?.entries ?? []);
  for (const { id, entries } of lines) add("beat", id, entries);
  const sorted = [...moments.values()].filter(({ changes }) => changes.length > 0).sort((a, b) => b.seq - a.seq);
  return joinSittings(sorted);
}

type Fields = Record<string, unknown> | null;

function fieldChanges(kind: "scene" | "beat", id: string, before: Fields, after: Fields): FieldChange[] {
  const fields = kind === "scene" ? SCENE_FIELDS : BEAT_FIELDS;
  return Object.entries(fields).flatMap(([field, label]) => {
    const old = textOf(before, field);
    const now = textOf(after, field);
    const order = after === null ? textOf(before, "order") : null;
    const characterId = field === "speaker" ? textOf(before, "characterId") : null;
    return old === now || (!old && !now) ? [] : [{ kind, id, field, label, before: old, after: now, ...(order && { order }), ...(characterId && { characterId }) }];
  });
}

const textOf = (data: Fields, field: string): Value => {
  const value = data?.[field];
  return typeof value === "string" ? value : null;
};

function joinSittings(moments: readonly Moment[]): Moment[] {
  const joined: Moment[] = [];
  for (const moment of moments) {
    const [change] = moment.changes;
    // The next thing that happened to the same words. He may have edited another line in between.
    const at = change ? joined.findLastIndex(({ changes }) => changes.some(({ id, field }) => id === change.id && field === change.field)) : -1;
    const later = joined[at];
    const next = later?.changes[0];
    const continues =
      change && later && next &&
      isTyping(moment) && isTyping(later) &&
      change.after === next.before &&
      later.author.name === moment.author.name &&
      Date.parse(later.at) - Date.parse(moment.at) < SAME_SITTING_MS;
    if (continues) {
      // The oldest name and whoever it belonged to, which can be nobody.
      const { characterId: _, ...rest } = next;
      const { before, characterId } = change;
      joined[at] = { ...later, changes: [{ ...rest, before, ...(characterId && { characterId }) }] };
    }
    else joined.push(moment);
  }
  return joined;
}

/** A burst of typing touches one field of one thing. */
const isTyping = ({ label, changes }: Moment) => label.startsWith("Edit ") && changes.length === 1;

/** Puts the old words back, as a new change that can itself be undone. */
export function putBack(store: Store, scene: Scene, moment: Moment): boolean {
  if (isLocked(scene) || !scene.projectId) return false;
  const { projectId } = scene;
  store.change(`Put back ${moment.label.charAt(0).toLowerCase()}${moment.label.slice(1)}`, (tx) => {
    const lost = new Map<string, { fields: Record<string, string>; order: string }>();
    const rewritten = new Set(moment.changes.flatMap(({ kind, id }) => (kind === "beat" ? [id] : [])));
    for (const change of moment.changes) {
      if (change.field === "status" && change.before === "approved") approve(store, tx, scene, { rewritten });
      else if (change.kind === "scene" || store.get("beat", change.id)) writeBack(store, scene, tx, change);
      else if (change.before) {
        const { fields } = lost.get(change.id) ?? { fields: {} };
        const { characterId } = change.field === "speaker" ? whoWas(store, projectId, change) : { characterId: null };
        lost.set(change.id, { fields: { ...fields, [change.field]: change.before, ...(characterId && { characterId }) }, order: change.order ?? "" });
      }
    }
    // Each goes back between the lines it stood between.
    const orders = beatsOf(store, scene).map((beat) => beat.data.order);
    for (const { fields, order: old } of [...lost.values()].sort((a, b) => compareRank(a.order, b.order))) {
      const after = orders.findIndex((order) => order >= old);
      const index = old === "" || after < 0 ? orders.length : after;
      const order = rankAt(orders, index);
      orders.splice(index, 0, order);
      tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId: scene.id, order }, fields) });
    }
  });
  return true;
}

/** An older name with whoever it belonged to then, if they are still in the cast. */
const whoWas = (store: Store, projectId: string, { before, characterId }: FieldChange): ReturnType<typeof speakerPatch> =>
  before && characterId && store.get("character", characterId) ? speakerPatch({ name: before, characterId }) : speakerLink(store, projectId, before ?? "");

function writeBack(store: Store, scene: Scene, tx: Transaction, change: FieldChange): void {
  const { kind, id, field, before } = change;
  if (kind === "beat") {
    if (field === "speaker") tx.patch("beat", id, whoWas(store, scene.projectId ?? "", change));
    // The recorded voice says the newer words.
    else if (field === "line") tx.patch("beat", id, { line: before ?? "" });
    else if (field === "action") tx.patch("beat", id, { action: before ?? "" });
  } else if (field === "frameAssetId") tx.patch("scene", id, { frameAssetId: before });
  else if (field === "status") tx.patch("scene", id, { status: before === "revise" ? "revise" : "open" });
  else if (field === "title" || field === "action" || field === "sound") tx.patch("scene", id, { [field]: before ?? "" });
}
