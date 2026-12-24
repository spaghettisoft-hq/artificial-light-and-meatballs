import { type Entity, type FieldConflict, idFrom, type Kind } from "../protocol";
import { type LocalOp, opsBetween, type Pending } from "./changes";
import { wordsIn } from "./held";
import { withCompany } from "./merge";
import { same } from "./same";

/*
 * The studio came back from a backup, so this device may know more than it does. What is different is worked out
 * here, by comparing what this device has with what the studio had right after it came back. Only what this device
 * had on top of that goes out again. So nothing that somebody wrote since is taken back, and nothing goes without
 * a word.
 *
 * What the studio had told this device and what he did here since go out one after the other. Another device was told
 * the same and sends the same first change, which counts once. The second is his alone, and is put together
 * with what others wrote like anything else he does.
 */

type Fields = Record<string, unknown>;

export type Found = {
  epoch: number;
  /** Everything in the studio now, deleted things too. */
  now: readonly Entity[];
  /** What the studio still knew when it came back, deleted things too. */
  base: readonly Entity[];
  /** The change that deleted something, where this device has it back already. */
  deletions: ReadonlyMap<string, string>;
};

type Layer = NonNullable<Pending["comesBack"]>;

export type Known = {
  ids: Iterable<string>;
  /** What the studio last said of it here. */
  copy: (id: string) => Entity | undefined;
  /** The same with what was still on its way back from the recovery before, which nobody did here either. */
  told: (id: string) => Entity | undefined;
  /** The same with everything he did since, except for what waits for his decision. */
  mine: (id: string) => Entity | undefined;
  /** How he made it, when the studio never answered that it has it. */
  made: (id: string) => Entity | undefined;
  /** All he wrote in it since, as one step. Undefined when he then deleted it himself. */
  wrote: (id: string) => LocalOp | undefined;
  /** The change he took back to have it again, when the studio hasn't heard of that yet. */
  undoes: (id: string) => string | undefined;
  /** What each field said when he changed it here. Somebody may have written there since, and he hasn't seen that. */
  before: (layer: Layer, id: string) => Fields;
  /** What he was looking at when he deleted it, without what he did in it himself. Somebody may have written there since. */
  saw: (layer: Layer, id: string) => Fields | undefined;
  /** These copies were read by an older page, which leaves out fields that it doesn't know. */
  isThin: boolean;
};

export type Draft = Pick<Pending, "id" | "label" | "ops" | "state" | "held" | "revertOf" | "comesBack">;

const LABELS = { copy: "Bring back what the backup didn’t have", his: "Keep what the studio had not heard of" } as const;
const STUDIO = "studio";
/** What others are in or about comes first. */
const FIRST: readonly Kind[] = ["brand", "campaign", "project", "character", "set", "reference", "scene"];

/** Up to one change of each layer for the studio's library and for each film, and what has to be undone or asked about on its own. */
export function toBringBack({ ids, copy, told, mine, made, wrote, undoes, before, saw, isThin }: Known, { epoch, now, base, deletions }: Found): Draft[] {
  const there = new Map(now.map((entity) => [entity.id, entity]));
  const was = new Map(base.map((entity) => [entity.id, entity]));
  const restores: Draft[] = [];
  const clashes: Draft[] = [];
  const layers = { copy: new Map<string, LocalOp[]>(), his: new Map<string, LocalOp[]>() };
  const homeOf = ({ id, kind, projectId }: Entity): string => projectId ?? (kind === "project" ? id : STUDIO);
  const add = (layer: Layer, entity: Entity | string, ops: readonly LocalOp[]): void => {
    const home = typeof entity === "string" ? entity : homeOf(entity);
    if (ops.length > 0) layers[layer].set(home, [...(layers[layer].get(home) ?? []), ...ops]);
  };
  const name = (what: string, contents: unknown): string => idFrom(`${epoch}/${what}/${inOrder(contents)}`);
  /** What he did on top of a copy. The studio only knows its revision if that is from before the backup. */
  const unsent = (layer: Layer, last: Entity, his: Entity, rev: number): LocalOp[] =>
    stepsBetween(last, his, isThin).map((op) => {
      if (op.op === "delete") {
        const seen = saw(layer, op.id) ?? op.seen;
        return { ...op, seen, baseRev: same(seen, op.seen) ? rev : 0 };
      }
      if (op.op !== "patch") return op;
      const seen = Object.fromEntries(Object.entries(before(layer, op.id)).filter(([field]) => field in op.patch));
      const isOnTop = Object.entries(seen).every(([field, value]) => same(value, op.before[field]));
      return { ...op, before: { ...op.before, ...seen }, baseRev: isOnTop ? rev : 0 };
    });

  for (const id of [...new Set(ids)].sort()) {
    const his = mine(id);
    if (!his) {
      // The page died before its disk had the copy, and only his words were in its journal. When the studio doesn't
      // have it either they go by themselves, and he is asked once another device brought it back.
      const words = wrote(id);
      if (words) add("his", there.get(id) ?? id, [words]);
      continue;
    }
    // The studio looks after these by itself.
    if (his.kind === "job" || his.kind === "approval") continue;
    const known = was.get(id);
    const current = there.get(id);
    const last = told(id);
    const isGone = current?.deleted ?? true;
    // Somebody else deleted it while he wrote in it. The studio may not know that any more, or not have it at all.
    const words = his.deleted ? wrote(id) : undefined;
    if (words && !current) {
      const ops = createAgain(alive(his));
      if (ops.length > 0) clashes.push({ id: name(id, his.data), label: LABELS.his, ops, state: "held", held: { fields: [goneFor(id)] }, comesBack: "his" });
      continue;
    }
    if (words) add("his", his, [words]);
    if (!known && current && last && !last.deleted && !current.deleted && same(last.data, current.data)) {
      // Another device was told the same, and brought it back first.
      add("his", his, unsent("his", last, his, 0));
      continue;
    }
    if (!known && current) {
      // Somebody deleted it since. They may never have seen what this device has, so he is asked about that too.
      const both = his.deleted ? null : clash(his, current);
      if (both) clashes.push({ ...both, id: name(id, his.data), label: LABELS.copy, comesBack: "copy" });
      continue;
    }
    if (!known) {
      const isThere = last !== undefined && !last.deleted;
      if (isThere) add("copy", last, createAgain(last));
      if (isThere) add("his", his, unsent("his", last, his, 0));
      else if (!his.deleted) add("his", his, createAgain(his));
      continue;
    }
    if (known.deleted && current?.deleted && current.rev > known.rev) {
      // Another device brought it back too, and then somebody deleted it again. To undo that would take along whatever
      // else they did in the same step, so he is asked.
      const gone = his.deleted ? null : clash(his, current);
      if (gone) clashes.push({ ...gone, id: name(id, his.data), label: LABELS.copy, comesBack: "copy" });
      continue;
    }
    // Up to `known` both have the same past. A copy from after it has all of it and more.
    const own = copy(id);
    const isNewer = own !== undefined && own.rev > known.rev;
    const from = isNewer ? known : (own ?? made(id));
    if (!from) continue;
    const restore = (layer: Layer, deletion: string | undefined): void => {
      if (isGone && deletion) restores.push({ id: name(id, deletion), label: LABELS[layer], ops: [{ op: "restore", id }], state: "ready", revertOf: deletion, comesBack: layer });
    };
    if (!last || (last.deleted && !his.deleted)) {
      // He has it back, and only then went on in it. If the studio lost the deletion too, there is nothing to take back.
      if (from.deleted && !his.deleted) restore("his", undoes(id));
      add("his", his, stepsBetween(his.deleted ? from : alive(from), his, isThin));
      continue;
    }
    if (isNewer) {
      if (from.deleted && !last.deleted) restore("copy", deletions.get(id));
      // It went there too, whoever did it.
      if (!last.deleted || !isGone) add("copy", last, stepsBetween(last.deleted ? from : alive(from), last, isThin));
    } else if (last !== own) add("copy", last, unsent("copy", from, last, from.rev));
    add("his", his, unsent("his", last, his, isNewer || last !== own ? 0 : last.rev));
  }

  const changes = (["copy", "his"] as const).flatMap((layer) =>
    [...layers[layer]]
      .sort(([a], [b]) => Number(b === STUDIO) - Number(a === STUDIO) || (a < b ? -1 : 1))
      .map(([home, all]): Draft => {
        const ops = inTurn(all);
        return { id: name(`${layer}/${home}`, ops), label: LABELS[layer], ops, state: "ready", comesBack: layer };
      }),
  );
  return [...restores, ...changes, ...clashes];
}

const goneFor = (id: string): FieldConflict => ({ id, field: "deleted", base: false, theirs: true });

const alive = (entity: Entity): Entity => ({ ...entity, deleted: false }) as Entity;

/** A file has to arrive again, so nobody can just say that it is there. */
function createAgain({ id, kind, projectId, data }: Entity): LocalOp[] {
  if (kind === "asset" || kind === "job" || kind === "approval") return [];
  const { seenAt: _, ...rest }: Fields = data;
  // Somebody was at work on this note, or is done with it. A new one starts at the beginning.
  if (kind === "note") {
    if (rest.state === "seen" || rest.state === "superseded") return [];
    if (rest.state !== "queued" || rest.source === "panel") rest.state = "draft";
  }
  return [{ op: "create", kind, id, projectId, data: rest }];
}

function stepsBetween(from: Entity, to: Entity, isThin: boolean): LocalOp[] {
  return opsBetween(from, to).flatMap((op): LocalOp[] => {
    if (op.op !== "patch") return [op];
    const changed = Object.entries(op.patch).filter(([field, value]) => field !== "seenAt" && !(isThin && value === null));
    if (changed.length === 0) return [];
    const [old, now]: [Fields, Fields] = [from.data, to.data];
    const patch = withCompany(to.kind, Object.fromEntries(changed), now);
    return [{ ...op, patch, before: Object.fromEntries(Object.keys(patch).map((field) => [field, old[field]])) }];
  });
}

/**
 * Another device brought the same thing back first, and nobody can say which of the two is newer. Both are kept, and
 * he says which one it is. When it was deleted there since, he says whether his comes back or goes too. Null when
 * they are the same.
 */
export function clash(his: Pick<Entity, "id" | "data">, current: Entity): Pick<Pending, "ops" | "state" | "held"> | null {
  const [yours, theirs]: [Fields, Fields] = [his.data, current.data];
  const all = [...new Set([...Object.keys(yours), ...Object.keys(theirs)])].filter((field) => field !== "seenAt");
  const differing = all.filter((field) => !same(yours[field], theirs[field]));
  if (differing.length === 0 && !current.deleted) return null;
  const patchOf = (fields: readonly string[]): LocalOp => ({
    op: "patch",
    id: his.id,
    baseRev: current.rev,
    patch: Object.fromEntries(fields.map((field) => [field, yours[field] ?? null])),
    before: Object.fromEntries(fields.map((field) => [field, theirs[field]])),
  });
  if (current.deleted) {
    // He is shown all of his words, also those that it had when it went.
    const shown = all.filter((field) => differing.includes(field) || wordsIn([patchOf([field])]).length > 0);
    return { ops: [patchOf(shown.length > 0 ? shown : all)], state: "held", held: { fields: [goneFor(his.id)] } };
  }
  return {
    ops: [patchOf(differing)],
    state: "held",
    held: { fields: differing.map((field) => ({ id: his.id, field, theirs: theirs[field], yours: yours[field] })) },
  };
}

/** New things in the order they need each other, then edits, then what goes. A scene is opened before its lines change, and approved last. */
function inTurn(ops: readonly LocalOp[]): LocalOp[] {
  const turnOf = (op: LocalOp): number => {
    if (op.op === "create") return FIRST.includes(op.kind) ? FIRST.indexOf(op.kind) : FIRST.length;
    if (op.op === "delete") return FIRST.length + 2;
    if (op.op !== "patch" || !("status" in op.patch)) return FIRST.length + 1;
    return op.patch.status === "approved" ? FIRST.length + 3 : FIRST.length;
  };
  return [...ops].sort((a, b) => turnOf(a) - turnOf(b));
}

/** The same text for the same contents. The revision an edit was made on is not part of what it says. */
function inOrder(value: unknown): string {
  return JSON.stringify(value, (key, each: unknown) => {
    if (key === "baseRev" || key === "before" || key === "seen") return undefined;
    if (typeof each !== "object" || each === null || Array.isArray(each)) return each;
    return Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

/** Whether two lists are about the same studio. One that knows nothing of what is here was never this one. */
export const isSameStudio = (mine: Iterable<string>, theirs: readonly Entity[]): boolean => {
  const known = new Set(theirs.map(({ id }) => id));
  const all = [...mine];
  return all.length === 0 || all.some((id) => known.has(id));
};
