import type { Entity, FieldConflict } from "../protocol";
import { isLook } from "./looks";
import type { LocalOp, Pending } from "./changes";
import { same } from "./same";

/*
 * What happens to a change the studio did not take. Nothing the director wrote may disappear, so a change
 * with words in it is held until he decides, and later ones that build on it wait behind it.
 */

/**
 * Fields the app fills in, which the director can simply do again. Every other text counts as his words, so
 * a field somebody adds later is kept without anybody remembering this list.
 */
const MACHINE = new Set(
  `id order type kind stage workspace aspect status state source seat severity author at seenAt vendor model provider engine
  likeness category template place feeling background sha256 mime media rights origin derived hex params`.split(/\s+/),
);
const isMachine = (field: string) => MACHINE.has(field) || isLook(field) || /Ids?$/.test(field);

/** The words in some steps, wherever they are, such as inside an alternate. */
export const wordsIn = (ops: readonly LocalOp[]): string[] => [...new Set(ops.flatMap((op) => (op.op === "create" ? wordsOf(op.data) : op.op === "patch" ? wordsOf(op.patch) : [])))];

function wordsOf(fields: Record<string, unknown>): string[] {
  const found = new Set<string>();
  const look = (value: unknown) => {
    if (typeof value === "string" && value.trim() !== "") found.add(value);
    else if (Array.isArray(value)) value.forEach(look);
    else if (typeof value === "object" && value !== null) {
      for (const [field, each] of Object.entries(value)) if (!isMachine(field)) look(each);
    }
  };
  look(fields);
  return [...found];
}

/**
 * The changes whose work is all in `version`, which was made from every one of them. Two tabs can have
 * written in the same place, and then only the last is in it. Those before it stay, as they were.
 */
export function carriedInto(version: Record<string, unknown>, changes: readonly Pending[]): readonly Pending[] {
  const there = new Set(wordsOf(version));
  const wrote = ({ ops }: Pending, words: string) => ops.some((op) => op.op === "patch" && wordsOf(op.patch).includes(words) && !wordsOf(op.before).includes(words));
  const last = changes.flatMap(({ over = [] }, index) =>
    over.map((tie) => ("shot" in tie ? index - 1 : there.has(tie.theirs) ? -1 : changes.slice(0, index).findLastIndex((each) => wrote(each, tie.theirs)))),
  );
  return changes.slice(Math.max(-1, ...last) + 1);
}

/** Words that came into something since he saw it, and that this change would delete with it. */
export function wordsLost(ops: readonly LocalOp[], serverCopy: (id: string) => Entity | undefined): string[] {
  const kept = wordsIn(ops);
  return ops.flatMap((op) => {
    const now = op.op === "delete" ? serverCopy(op.id) : undefined;
    if (op.op !== "delete" || !now || now.deleted) return [];
    const patch = Object.fromEntries(Object.entries(now.data).filter(([field, value]) => !same(value, op.seen[field])));
    return wordsIn([{ ...op, op: "patch", patch, before: op.seen }]).filter((words) => !kept.some((each) => each.includes(words)));
  });
}

export const isDeletion = ({ field, theirs }: FieldConflict): boolean => field === "deleted" && theirs !== false;

/** Why a change is held: somebody else changed it, deleted it, or the studio said no. */
export type HeldReason = "changed" | "deleted" | "refused";

export function heldReason({ fields, message }: NonNullable<Pending["held"]>): HeldReason {
  if (fields.some(isDeletion)) return "deleted";
  return message === undefined ? "changed" : "refused";
}

/** True when this change says what the field holds, by patching it or by creating its entity. */
export function writes({ ops }: Pending, id: string, field: string): boolean {
  return ops.some((op) => op.id === id && (op.op === "create" || (op.op === "patch" && field in op.patch)));
}

/** What this change leaves in the field. */
export function written({ ops }: Pending, id: string, field: string): unknown {
  const step = ops.findLast((op) => op.id === id && (op.op === "create" || (op.op === "patch" && field in op.patch)));
  return step?.op === "create" ? step.data[field] : step?.op === "patch" ? step.patch[field] : undefined;
}

/** The change whose text is on screen, which is the last one to write the field. */
export const topOf = (waiting: readonly Pending[], id: string, field: string): Pending | undefined =>
  waiting.findLast((each) => writes(each, id, field));

/** Puts a value into a change, whichever of its steps the field belongs to. */
export function writeInto(pending: Pending, id: string, field: string, value: unknown, before: unknown): void {
  const step = pending.ops.findLast((op) => op.id === id && (op.op === "create" || op.op === "patch"));
  if (step?.op === "create") {
    pending.wroteIn = [...new Set([...(pending.wroteIn ?? []), id])];
    if (value === null) delete step.data[field];
    else step.data[field] = value;
  } else if (step?.op === "patch") {
    if (!(field in step.patch)) step.before[field] = before;
    step.patch[field] = value;
  }
  for (const each of pending.held?.fields ?? []) if (each.id === id && each.field === field) each.yours = value;
}

/**
 * A change waits while an earlier held one that it builds on has to be settled first, and so does
 * whatever builds on that one. Sending any of them would jump the queue.
 */
export function isBlocked(pending: Pending, waiting: readonly Pending[]): boolean {
  const stuck: Pending[] = [];
  for (const each of waiting) {
    const waits = stuck.some((earlier) => dependsOn(each, earlier));
    if (each === pending) return waits;
    if (waits || each.state === "held") stuck.push(each);
  }
  return false;
}

function dependsOn(pending: Pending, held: Pending): boolean {
  if (pending.revertOf === held.id) return true;
  // Words can wait for something to come back. It never waits for them.
  if (pending.ops.every((op) => op.op === "restore")) return false;
  const gone = new Set(held.held?.fields.filter(isDeletion).map((each) => each.id));
  return pending.ops.some((op) =>
    held.ops.some((first) => {
      if (first.op === "create" && JSON.stringify(op).includes(first.id)) return true;
      if (first.id !== op.id) return false;
      if (first.op !== "patch" || op.op !== "patch" || gone.has(op.id)) return true;
      return Object.keys(op.patch).some((field) => field in first.patch);
    }),
  );
}

/** True when a change makes no sense before the other: it takes it back, or is about the same thing or something it made. */
export function buildsOn(later: Pending, first: Pending): boolean {
  if (later.revertOf === first.id) return true;
  if (later.ops.every((op) => op.op === "restore")) return false;
  const made = new Set(first.ops.flatMap((op) => (op.op === "create" ? [op.id] : [])));
  return later.ops.some((op) => first.ops.some((each) => each.id === op.id) || mentions(op, made).length > 0);
}

/** Which of these ids a step needs, as its own subject or inside what it writes. */
export function mentions(op: LocalOp, ids: { has: (id: string) => boolean }): string[] {
  const found = new Set<string>();
  const look = (value: unknown) => {
    if (typeof value === "string" && ids.has(value)) found.add(value);
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(look);
  };
  look(op.id);
  if (op.op === "create") look(op.data);
  if (op.op === "patch") look(op.patch);
  return [...found];
}

/**
 * Pulls later typing in the same place into the held change, so the director is asked once and about his
 * newest words. Only typing that went on from the held words counts. Words from another tab never saw
 * them, so they stay on their own and he is asked about them next. Returns the queue without the
 * changes that are now part of the held one.
 */
export function foldLater(held: Pending, waiting: readonly Pending[]): { waiting: Pending[]; folded: string[] } {
  const start = waiting.indexOf(held);
  const folded: string[] = [];
  const mine = new Set(held.ops.flatMap((op) => (op.op === "create" || op.op === "patch" ? [op.id] : [])));
  const gone = new Set(held.held?.fields.filter(isDeletion).map((each) => each.id));
  const covered = (op: LocalOp) =>
    op.op === "patch" &&
    mine.has(op.id) &&
    Object.keys(op.patch).every((field) =>
      writes(held, op.id, field) ? same(op.before[field], written(held, op.id, field)) : gone.has(op.id),
    );
  const left = waiting.filter((each, index) => {
    // Typing only. An undo or a redo is a step of its own, and it goes when the held change has gone.
    if (index <= start || each.burst === undefined || !each.ops.every(covered)) return true;
    for (const op of each.ops) {
      if (op.op !== "patch") continue;
      for (const [field, value] of Object.entries(op.patch)) writeInto(held, op.id, field, value, op.before[field]);
    }
    // Words are as old as when he wrote them, not as the change they joined.
    if (each.at > held.at) held.at = each.at;
    folded.push(each.id);
    return false;
  });
  return { waiting: left, folded };
}

/**
 * What a held change says by now. Later ones can go on from it and still wait on their own, such as what he
 * typed on a picture. They are part of what he is asked about. One that never saw these words is not.
 */
export function newestOf(held: Pending, waiting: readonly Pending[]): LocalOp[] {
  const later = waiting.slice(waiting.indexOf(held) + 1).flatMap(({ ops }) => ops);
  return held.ops.map((op) => {
    if (op.op !== "patch") return op;
    const patch = { ...op.patch };
    for (const each of later) {
      if (each.op !== "patch" || each.id !== op.id) continue;
      for (const [field, value] of Object.entries(each.patch)) if (field in patch && same(each.before[field], patch[field])) patch[field] = value;
    }
    return { ...op, patch };
  });
}

/** The entity a held change is about, which is the one it collided on or else its first. */
export const aboutOf = ({ ops, held }: Pending): string | undefined => held?.fields[0]?.id ?? ops[0]?.id;
