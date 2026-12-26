import {
  type ChangeRequest,
  type DataOf,
  type EditableKind,
  type Entity,
  type FieldConflict,
  newId,
  type Op,
  type PatchOf,
  type ScenePrevis,
} from "../protocol";
import { isSameShot, type Tie, withCompany } from "./merge";
import { same } from "./same";

type Fields = Record<string, unknown>;

/**
 * One step of a change as this client sees it. A patch remembers what each field held before, so
 * it can be shown, undone, and checked against a newer server copy without asking anyone.
 */
type Create = { op: "create"; kind: EditableKind; id: string; projectId: string | null; data: Fields };

export type LocalOp =
  | Create
  | { op: "patch"; id: string; baseRev: number; patch: Fields; before: Fields }
  /** `seen` is what the director was looking at when he deleted it. */
  | { op: "delete"; id: string; baseRev: number; seen: Fields; made?: Create }
  /** Only the local half of undoing a delete. The server restores through revert. */
  | { op: "restore"; id: string; made?: Create };

/** A change that has not had its 200 yet. It is in IndexedDB before it is sent. */
export type Pending = {
  id: string;
  /** Place in the queue. */
  n: number;
  /** The tab that owns it. Another tab adopts it only after that one is gone. */
  owner: string;
  /**
   * The changes that this one took the place of. A page can die when only its journal has this one, and then they are
   * still on the disk. The journal can't say that something is gone, so this does.
   */
  insteadOf?: string[];
  /** Counts saves, so a page-close journal can tell which copy is newer. */
  version: number;
  at: string;
  label: string;
  ops: LocalOp[];
  /**
   * Sent, and not answered yet. The studio may have it already, so it goes again before anything else.
   * Until it is answered it can't be merged with anything, and has to stay word for word what was sent.
   * It says when it was first sent. An older ALM only wrote down that it was.
   */
  asked?: string | true;
  /** Sends a revert of this change. `ops` is then what the screen shows meanwhile. */
  revertOf?: string;
  /**
   * An undo or a redo that this device works out itself, because somebody went on since. It leaves alone
   * what they changed.
   */
  takesBack?: boolean;
  /** open: still being typed. ready: waiting to send. held: refused, waiting for the director. */
  state: "open" | "ready" | "held";
  /**
   * The studio lost this when it came back from a backup, or had not heard of it by then. None of it may go without a
   * word, also when no words of his are in it. `copy` is what the studio had said itself. Another device may know a
   * newer version of that, so it never goes over anything. `his` is what he did here since.
   */
  comesBack?: "copy" | "his";
  /** Keystrokes with the same key join one change. */
  burst?: string;
  /** What this change makes and he has written in since. Turning the change down does not lose it. */
  wroteIn?: string[];
  held?: { fields: FieldConflict[]; message?: string };
  /** What this one went over when it was put together with others. Some of it may be his too, from another tab. */
  over?: Tie[];
};

/** Collects the steps of one undoable change. */
export class Transaction {
  readonly ops: LocalOp[] = [];
  /** Every field it set, as `id:field`, even to what it said already. The text on screen may differ. */
  readonly named = new Set<string>();

  constructor(private readonly read: (id: string) => Entity | undefined) {}

  create<K extends EditableKind>(kind: K, entity: { id?: string; projectId: string | null; data: DataOf<K> }): string {
    const id = entity.id ?? newId();
    this.ops.push({ op: "create", kind, id, projectId: entity.projectId, data: { ...entity.data } });
    return id;
  }

  patch<K extends EditableKind>(kind: K, id: string, patch: PatchOf<K>): void {
    const entity = this.current(id);
    if (entity?.kind !== kind) return;
    const data: Fields = entity.data;
    const changed: Fields = {};
    const before: Fields = {};
    for (const [field, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      this.named.add(`${id}:${field}`);
      if (same(value, data[field] ?? null)) continue;
      changed[field] = value;
      before[field] = data[field];
    }
    if (Object.keys(changed).length === 0) return;
    const all = withCompany(kind, changed, data);
    for (const field of Object.keys(all)) before[field] = data[field];
    this.ops.push({ op: "patch", id, baseRev: entity.rev, patch: all, before });
  }

  delete(id: string): void {
    const entity = this.current(id);
    if (entity) this.ops.push({ op: "delete", id, baseRev: entity.rev, seen: entity.data });
  }

  /** Reads through the steps so far, so a change can build on itself. */
  private current(id: string): Entity | undefined {
    const entity = applyOps(this.read(id), id, this.ops);
    return entity?.deleted ? undefined : entity;
  }
}

/** What an entity looks like after some local steps. */
export function applyOps(start: Entity | undefined, id: string, ops: readonly LocalOp[], at?: string): Entity | undefined {
  let entity = start;
  for (const op of ops) {
    if (op.id !== id) continue;
    if (op.op === "create") {
      entity = {
        id,
        kind: op.kind,
        projectId: op.projectId,
        rev: 1,
        data: op.data,
        deleted: false,
        updatedAt: at ?? new Date().toISOString(),
        updatedBy: { type: "owner", name: "Director" },
        // The transaction typed this data by its kind when the op was made.
      } as Entity;
      continue;
    }
    if (!entity) continue;
    if (op.op === "patch") {
      const data: Fields = { ...entity.data };
      for (const [field, value] of Object.entries(op.patch)) {
        if (value === null) delete data[field];
        else data[field] = value;
      }
      entity = { ...entity, data, ...(!isGlance([op]) && { updatedAt: at ?? entity.updatedAt, updatedBy: { type: "owner", name: "Director" } }) } as Entity;
    } else {
      entity = { ...entity, deleted: op.op === "delete" };
    }
  }
  return entity;
}

export function invert(ops: readonly LocalOp[]): LocalOp[] {
  return ops.toReversed().map((op): LocalOp => {
    // `made` is what was created, for making it again when the studio never had it.
    if (op.op === "create") return { op: "delete", id: op.id, baseRev: 0, seen: {}, made: op };
    if (op.op === "restore") return { op: "delete", id: op.id, baseRev: 0, seen: {}, ...(op.made && { made: op.made }) };
    if (op.op === "delete") return { op: "restore", id: op.id, ...(op.made && { made: op.made }) };
    const patch: Fields = {};
    for (const field of Object.keys(op.patch)) patch[field] = op.before[field] ?? null;
    return { op: "patch", id: op.id, baseRev: 0, patch, before: op.patch };
  });
}

/**
 * What the worker keeps up behind the work: a finished render on its cut, a name for the drawing that was
 * showing all along, so there is something to go back to, or the drawing of a place from new words. It lands
 * whenever it is ready, and Cmd+Z goes past it to what he did or saw happen. Another drawing from the same
 * words is one he asked for. So does the clip of a scene in 3D: his step is what he turned, and not that it was filmed.
 */
export function isUpkeep(op: LocalOp): boolean {
  if (op.op !== "patch") return false;
  const fields = Object.keys(op.patch);
  const isRender = fields.includes("renderAssetId") && fields.every((field) => field === "renderAssetId" || field === "status");
  const isPlace = fields.includes("emptyFrom") && fields.every((field) => field === "emptyFrom" || field === "emptyAssetId");
  const isFilmed = fields.join() === "previs" && isOnlyFilmed(op.before.previs as ScenePrevis | undefined, op.patch.previs as ScenePrevis | null);
  return isRender || isPlace || isFilmed || (fields.join() === "pickedTakeId" && op.before.pickedTakeId === undefined);
}

/** A clip that lies ready on a scene that was never in 3D changes nothing that he sees either. */
const isOnlyFilmed = (before: ScenePrevis | undefined, after: ScenePrevis | null): boolean => after !== null && (before ? isSameShot(before, after) : after.mode === "keyframe");

/** ALM puts the first cut together by itself, minutes after his yes. Cmd+Z in that moment is about his own last edit. */
export const isFirstCut = (ops: readonly LocalOp[]): boolean =>
  ops.some((op) => op.op === "patch" && typeof op.patch.mainCutId === "string" && op.before.mainCutId === undefined && ops.some(({ op: does, id }) => does === "restore" && id === op.patch.mainCutId));

/** He looked at a film. It is kept so that his other devices know, and it is no edit: no undo, no question, and the film is no newer for it. */
export const isGlance = (ops: readonly LocalOp[]): boolean => ops.length > 0 && ops.every((op) => op.op === "patch" && Object.keys(op.patch).join() === "seenAt");

/**
 * Whether a change writes a field with more fields inside, such as the mix of a cut. The whole field is sent,
 * so what this page doesn't know in there would go. A plain value has nothing in it to lose.
 */
export const isWhole = ({ ops, revertOf }: Pick<Pending, "ops" | "revertOf">): boolean => {
  const hasFields = (value: unknown): boolean => (Array.isArray(value) ? value.some(hasFields) : typeof value === "object" && value !== null);
  return revertOf === undefined && ops.some((op) => op.op === "patch" && Object.values(op.patch).some(hasFields));
};

/** The steps that turned one server copy into the next. This is how agent edits become undoable. */
export function opsBetween(before: Entity | undefined, after: Entity): LocalOp[] {
  if (!before || (before.deleted && !after.deleted)) return [{ op: "restore", id: after.id }];
  if (after.deleted) return before.deleted ? [] : [{ op: "delete", id: after.id, baseRev: before.rev, seen: before.data }];
  const from: Fields = before.data;
  const to: Fields = after.data;
  const patch: Fields = {};
  const old: Fields = {};
  for (const field of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (same(from[field], to[field])) continue;
    patch[field] = to[field] ?? null;
    old[field] = from[field];
  }
  if (Object.keys(patch).length === 0) return [];
  return [{ op: "patch", id: after.id, baseRev: before.rev, patch, before: old }];
}

export function toRequest(pending: Pending): ChangeRequest {
  const ops = pending.ops.flatMap((op): Op[] => {
    if (op.op === "restore") return [];
    if (op.op === "create") return [op];
    if (op.op === "delete") return [{ op: "delete", id: op.id, baseRev: op.baseRev }];
    return [{ op: "patch", id: op.id, baseRev: op.baseRev, patch: op.patch }];
  });
  return { id: pending.id, label: pending.label, ops };
}

/**
 * Moves a waiting change onto a newer server copy when that copy still says what the director saw. His own
 * earlier changes get here this way. If somebody else changed a field he patched, or anything in
 * something he deleted, the old base stays, so the server can tell and answers with a conflict.
 */
export function rebase(pending: Pending, entity: Entity): void {
  for (const op of pending.ops) rebaseStep(op, entity);
}

export function rebaseStep(op: LocalOp, { id, rev, data }: Entity): void {
  if (op.id !== id || op.op === "create" || op.op === "restore") return;
  const now: Fields = data;
  if (op.op === "delete" ? same(now, op.seen) : Object.keys(op.patch).every((field) => same(now[field], op.before[field]))) op.baseRev = rev;
}
