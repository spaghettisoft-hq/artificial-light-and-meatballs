import type { DataOf } from "../protocol";
import type { Store, Transaction } from "../store";
import { beatsOf, isLocked, scenesOf, shotsOf } from "./read";
import { speakerLink } from "./speakers";

type Place =
  | { kind: "scene"; field: "title" | "action" | "sound" }
  | { kind: "beat"; field: "speaker" | "line" | "action" }
  | { kind: "alternate"; alternateId: string }
  | { kind: "shot"; field: "title" | "camera" | "prompt" };

/** One text that holds the words being looked for. */
export type Match = {
  /** Stays the same while he types, so a skipped match stays skipped. */
  key: string;
  sceneId: string;
  id: string;
  place: Place;
  /** What this text is, for the list. */
  label: string;
  text: string;
  count: number;
  locked: boolean;
};

const LABELS = { title: "Title", action: "Action", sound: "Sound", speaker: "Speaker", line: "Line", camera: "Camera", prompt: "Prompt" };

/** Finds words whatever their case. Straight and curly quotes are the same. */
export function patternFor(query: string): RegExp | null {
  if (!query.trim()) return null;
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’‘]/g, "['’‘]").replace(/["“”]/g, "[\"“”]");
  return new RegExp(literal, "giu");
}

export function findInScript(store: Store, projectId: string, query: string): Match[] {
  const pattern = patternFor(query);
  if (!pattern) return [];
  const found: Match[] = [];
  for (const scene of scenesOf(store, projectId)) {
    const isSceneLocked = isLocked(scene);
    const look = (id: string, place: Place, text: string | undefined, label: string) => {
      const count = text?.match(pattern)?.length ?? 0;
      if (!text || count === 0) return;
      const locked = isSceneLocked && place.kind !== "shot";
      const spot = place.kind === "alternate" ? place.alternateId : place.field;
      found.push({ key: `${id}:${spot}`, sceneId: scene.id, id, place, label, text, count, locked });
    };
    for (const field of ["title", "action", "sound"] as const) look(scene.id, { kind: "scene", field }, scene.data[field], LABELS[field]);
    for (const { id, data } of beatsOf(store, scene)) {
      for (const field of ["speaker", "action", "line"] as const) {
        look(id, { kind: "beat", field }, data[field], field === "line" ? (data.speaker ?? LABELS.line) : LABELS[field]);
      }
      for (const each of data.alternates) {
        if (each.text !== data.line) look(id, { kind: "alternate", alternateId: each.id }, each.text, "Other line");
      }
    }
    for (const { id, data } of shotsOf(store, scene)) {
      for (const field of ["title", "camera", "prompt"] as const) look(id, { kind: "shot", field }, data[field], field === "title" ? "Shot" : LABELS[field]);
    }
  }
  return found;
}

/** Changes the words in one text. A word in capitals stays in capitals, so a speaker cue still reads like one. */
export function replaceIn(text: string, query: string, replacement: string): string {
  const pattern = patternFor(query);
  if (!pattern) return text;
  const isCaps = (word: string) => word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase();
  return text.replace(pattern, (word) => (isCaps(word) && !isCaps(query) ? replacement.toUpperCase() : replacement));
}

/**
 * Writes every match as one step. A locked scene has to go back to Revise first, and that is part of
 * the same step, so one undo puts all of it back.
 */
export function replaceMatches(store: Store, matches: readonly Match[], query: string, replacement: string): void {
  const label = `Change “${query}” to “${replacement}”`;
  store.change(label, (tx) => {
    const unlocked = new Set(matches.filter((match) => match.locked).map((match) => match.sceneId));
    for (const sceneId of unlocked) tx.patch("scene", sceneId, { status: "revise" });
    const alternates = new Map<string, Map<string, string>>();
    for (const { id, sceneId, place, text } of matches) {
      const next = replaceIn(text, query, replacement);
      const projectId = store.get("scene", sceneId)?.projectId ?? "";
      if (place.kind === "scene") tx.patch("scene", id, { [place.field]: next });
      else if (place.kind === "shot") tx.patch("shot", id, { [place.field]: next });
      else if (place.kind === "alternate") alternates.set(id, (alternates.get(id) ?? new Map()).set(place.alternateId, next));
      else if (place.field === "speaker") tx.patch("beat", id, speakerLink(store, projectId, next));
      // The recorded voice says the old words.
      else if (place.field === "line") tx.patch("beat", id, { line: next });
      else tx.patch("beat", id, { action: next });
    }
    for (const [id, texts] of alternates) writeAlternates(store, tx, id, texts);
  });
}

function writeAlternates(store: Store, tx: Transaction, id: string, texts: ReadonlyMap<string, string>): void {
  const old: DataOf<"beat">["alternates"] = store.get("beat", id)?.data.alternates ?? [];
  tx.patch("beat", id, { alternates: old.map((each) => ({ ...each, text: texts.get(each.id) ?? each.text })) });
}
