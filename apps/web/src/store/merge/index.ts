import type { Entity, Kind } from "../../protocol";
import type { LocalOp } from "../changes";
import { same } from "../same";
import { listsIn, mergeCharacter } from "./character";
import { mergeCut } from "./cut";
import { isMeme, type Meme, mergeMeme } from "./meme";
import { mergeScene } from "./scene";
import { type Fields, type Later, mergeFields, type Tie } from "./three-way";
import type { Timeline } from "./timeline";

export { mergeCut } from "./cut";
export { isSameShot } from "./scene";
export type { Tie } from "./three-way";
export { pieceOf, type Timeline } from "./timeline";

/** How two people's changes to the same thing are put together, for kinds where nobody has to be asked. */
type Merge = {
  /** These only make sense together, so a change to one of them sends them all. It may depend on what the thing is. */
  fields: (...versions: Fields[]) => readonly string[];
  merge: (was: Fields, mine: Fields, theirs: Fields, later?: Later) => { merged: Fields; ties: readonly Tie[] };
  /** Whether my value may go over this one of theirs in another field of the same change. */
  yields?: (field: string, theirs: unknown) => boolean;
  /** Fields that nobody is asked about, though they stand by themselves. Mine wins. */
  alone?: readonly string[];
  /** What else has to change now that mine goes on top. */
  also?: (now: Fields) => Fields;
};

const CUT = ["sections", "mix", "signs", "captions"];

const MERGES: Partial<Record<Kind, Merge>> = {
  cut: {
    // The shape of a meme belongs to its layout, and its name is what it says.
    fields: (...versions) => (versions.some(isMeme) ? [...CUT, "format", "name"] : CUT),
    merge: (was, mine, theirs, later) => {
      // The fields were typed as a cut's when the change was made, and theirs came through the protocol.
      const { cut, ties } = [was, mine, theirs].some(isMeme) ? mergeMeme(was as Meme, mine as Meme, theirs as Meme, later) : mergeCut(was as Timeline, mine as Timeline, theirs as Timeline, later);
      return { merged: cut, ties };
    },
    alone: ["name"],
    // Whether there is a render follows from the edit. An approved cut is fixed for good.
    yields: (field, theirs) => field === "status" && theirs !== "approved",
    also: ({ status }) => (status === "ready" || status === "rendering" ? { status: "draft" } : {}),
  },
  // Every list goes by itself. The words are fields of their own, so two people's only meet in the same one.
  character: { fields: (_, patch) => listsIn(patch), merge: mergeCharacter },
  // The words of a scene are fields of their own, so two people's only meet in the same one.
  scene: { fields: () => ["previs"], merge: (was, mine, theirs) => mergeScene(was, mine, theirs) },
  // Two new cuts can be made at once. Both stay, and mine is the one to go on with.
  project: { fields: () => ["mainCutId"], merge: (was, mine, theirs) => ({ merged: mergeFields(was, mine, theirs), ties: [] }) },
};

export const isMerged = (kind: Kind): boolean => MERGES[kind] !== undefined;

/** The fields of a change that are put together with somebody else's. Two versions of any other field are his to choose from. */
export const mergedFields = (kind: Kind, ...versions: Fields[]): readonly string[] => MERGES[kind]?.fields(...versions) ?? [];

/** Adds the fields that have to go along with those a change names. */
export function withCompany(kind: Kind, patch: Fields, data: Fields): Fields {
  const fields = MERGES[kind]?.fields(data, patch) ?? [];
  if (!fields.some((field) => field in patch)) return patch;
  return { ...Object.fromEntries(fields.map((field) => [field, data[field] ?? null])), ...patch };
}

/** Whether a step that takes something back can be worked out here, on top of what somebody did since. */
export function canTakeBack(op: LocalOp, entity: Entity | undefined): boolean {
  if (!entity || entity.deleted || op.op !== "patch") return false;
  const { data } = entity;
  // An approved cut is fixed for good.
  if ("status" in data && data.status === "approved") return false;
  return MERGES[entity.kind]?.fields(op.before, op.patch, data).some((field) => field in op.patch) ?? false;
}

/** Whether nothing of it is left to take back. That a cut would no longer count as rendered is no change by itself. */
export function isTakenBack(op: Extract<LocalOp, { op: "patch" }>, { kind, data }: Entity): boolean {
  const now: Fields = data;
  return Object.keys(op.patch).every((field) => same(now[field] ?? null, op.patch[field] ?? null) || (MERGES[kind]?.yields?.(field, now[field]) ?? false));
}

/**
 * Puts one waiting step on top of what is there now. `now` is the studio's copy with every earlier
 * waiting step on it. The step says afterwards what it changes in that, so it can be sent, undone and
 * merged again. Returns the words that mine went over, or nothing when the step stays as it is. One that
 * takes something back goes over nobody: where both changed the same thing, what is there now stays.
 */
export function mergeOnto(op: Extract<LocalOp, { op: "patch" }>, { kind, rev }: Entity, now: Fields, takesBack = false): readonly Tie[] | undefined {
  const own = MERGES[kind];
  const patched = Object.keys(op.patch);
  if (!own || rev < op.baseRev) return undefined;
  const { yields, also } = own;
  const alone = takesBack ? [] : (own.alone ?? []);
  const fields = own.fields(op.before, op.patch, now);
  if (!patched.some((field) => fields.includes(field) || alone.includes(field))) return undefined;
  // The studio has it already, and its answer is on the way.
  if (patched.every((field) => same(now[field] ?? null, op.patch[field] ?? null))) return undefined;
  const others = patched.filter((field) => !fields.includes(field));
  const isFree = (field: string) => same(now[field], op.before[field]) || alone.includes(field) || (yields?.(field, now[field]) ?? false);
  const canGo = others.every(isFree);
  if (fields.every((field) => !(field in op.patch) || same(now[field], op.before[field])) && (!canGo || op.baseRev === rev)) return undefined;

  if (canGo && others.length === patched.length) {
    // Only his name for it, over theirs.
    for (const field of others) op.before[field] = now[field];
    op.baseRev = rev;
    return [];
  }

  const pickFrom = (from: Fields) => (field: string) => {
    const value = field in op.patch ? from[field] : now[field];
    return value === undefined || value === null ? [] : [[field, value] as const];
  };
  const [was, mine] = [op.before, op.patch].map((from) => Object.fromEntries(fields.flatMap(pickFrom(from)))) as [Fields, Fields];
  const theirs = Object.fromEntries(fields.flatMap((field) => (now[field] === undefined ? [] : [[field, now[field]]])));
  const { merged, ties } = takesBack ? { ...own.merge(was, theirs, mine, "mine"), ties: [] } : own.merge(was, mine, theirs);
  // Taken back on top of what somebody did since, it is a cut that nobody rendered, whatever it was before.
  const more = { ...also?.(now), ...(takesBack && also?.(op.patch)) };
  op.patch = { ...op.patch, ...more, ...Object.fromEntries(fields.map((field) => [field, merged[field] ?? null])) };
  op.before = { ...op.before, ...Object.fromEntries([...fields, ...Object.keys(more)].map((field) => [field, now[field]])) };
  if (canGo) {
    for (const field of others) op.before[field] = now[field];
    op.baseRev = rev;
  }
  return ties;
}

/** One quiet sentence for words of somebody else that went under his. Nothing is said when nothing did. */
export function tieLine(ties: readonly Tie[]): string | undefined {
  const words = ties.flatMap((tie) => ("theirs" in tie ? [tie] : []));
  const [first, ...more] = words;
  if (!first) return ties.length > 0 ? "Your version of this shot replaced one from another device. Undo brings it back." : undefined;
  if (more.length > 0) return `Your words replaced ${words.length} lines that were just written somewhere else. Undo brings them back.`;
  if (!first.mine.trim()) return `You took out “${first.theirs}”, which was just written somewhere else. Undo brings it back.`;
  return `Your “${first.mine}” replaced “${first.theirs}”, which was just written somewhere else. Undo brings it back.`;
}
