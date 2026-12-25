import {
  type Author,
  type ChangeEvent,
  type DataOf,
  type EditableKind,
  type Entity,
  type EntityOf,
  type FieldConflict,
  type Kind,
  newId,
  type Recovery,
} from "../protocol";
import type { Api } from "./api";
import { applyOps, invert, isFirstCut, isGlance, isUpkeep, isWhole, type LocalOp, opsBetween, type Pending, Transaction } from "./changes";
import { Disk, type Meta } from "./disk";
import { carriedInto, aboutOf, heldReason, type HeldReason, isDeletion, newestOf, wordsIn, wordsLost, writes, written } from "./held";
import { canTakeBack, mergeOnto } from "./merge";
import { Outbox, renamed } from "./outbox";
import { type Found, toBringBack } from "./recovery";
import { Replica } from "./replica";
import { same } from "./same";
import { Asks, Said } from "./said";
import { Saver } from "./saver";
import { StudioProviders } from "./providers";
import { StudioSettings } from "./settings";
import { StudioTools } from "./tools";
import { Sync, type SyncStatus } from "./sync";
import { LineDisk, TypedLines } from "./typed";
import { type Step, UndoStack } from "./undo";
import { Uploads } from "./uploads";

/** Fields that hold plain text, which is what a person can type into. */
export type TextField<K extends Kind> = {
  [F in keyof DataOf<K>]-?: string extends NonNullable<DataOf<K>[F]> ? F : never;
}[keyof DataOf<K>] &
  string;

/** A change of the director's that the studio did not take, with the words in it. */
export type LostEdit = {
  changeId: string;
  /** What it is about. */
  id: string;
  /** Missing when a recovery took it and no device has it any more. Then only his words are left. */
  entity: Entity | undefined;
  words: string[];
  why: HeldReason;
  /** The studio's own sentence, when it refused. */
  message?: string;
  /** The other version, when somebody else changed the same text. */
  theirs?: string;
  /** What else goes when he keeps his, such as new words in a line that this joined to another. */
  alsoGoes: string[];
  /** It is an approved cut, which never takes his words. A new version can. */
  isFixed: boolean;
};

export type HeldEdit = {
  changeId: string;
  field: FieldConflict;
  message?: string;
  /** Somebody deleted this while the director was writing in it. `bringBack` restores it with his words. */
  gone?: boolean;
  /** As in `LostEdit`. */
  alsoGoes: string[];
};

export type StoreOptions = {
  database: string;
  api: Api;
  /** A pause this long ends a typing burst and sends it. */
  pauseMs?: number;
};

const UNDO_TRIES = 3;
const SENT_KEPT = 500;

/**
 * Whether an agent's change is a step he would undo. Pitches filling in, notes moving along and
 * voices are not, so Cmd+Z goes past them to something he saw happen to the film.
 */
function isSeen(entity: Entity, before: Entity | undefined): boolean {
  if (entity.kind === "pitch") return false;
  // A note the crew left is new on the film. A panel's findings are his to dismiss one by one.
  if (entity.kind === "note") return before === undefined && entity.data.source !== "panel";
  if (entity.kind !== "beat" || before?.kind !== "beat") return true;
  const { voiceAssetId: _, ...words } = entity.data;
  const { voiceAssetId: __, ...oldWords } = before.data;
  return JSON.stringify(words) !== JSON.stringify(oldWords);
}

/** A change with a job or money in it is work landing, such as a take. It is not a step Cmd+Z can take back. */
const isWork = ({ kind }: Entity): boolean => kind === "job" || kind === "approval";

const OWNER: Author = { type: "owner", name: "Director" };

/**
 * The local-first store. Reads are synchronous from memory. An edit shows in the same frame, is in
 * IndexedDB a few milliseconds later, and reaches the server in order whenever it can.
 */
export class Store {
  readonly replica: Replica;
  readonly api: Api;
  readonly uploads: Uploads;
  /** Words he is typing on a picture. */
  readonly typed: TypedLines;
  /** What he set once for every film. Read it with `useSelect`, as entities are. */
  readonly settings: StudioSettings;
  /** Which providers have an API key and a cap. Read it the same way, while `watch` keeps it fresh. */
  readonly providers: StudioProviders;
  /** The programs and models on the studio's computer. Read them the same way. */
  readonly tools: StudioTools;
  readonly said = new Said();
  readonly asks = new Asks();
  status: SyncStatus = "starting";
  /** One plain sentence for something the director could not have seen otherwise. */
  notice: { id: string; text: string } | null = null;
  /** The studio came back from a backup, and the director hasn't said yet that they have seen it. */
  recovery: Recovery | null = null;
  /** The project on screen. Undo includes agent edits made here. */
  projectOnScreen: string | null = null;

  private readonly disk: Disk | null;
  private readonly outbox: Outbox;
  /** Writes the studio's copies. The director's own edits have their own lane in the outbox. */
  private readonly mirror: Saver;
  private readonly sync: Sync;
  private readonly history = new UndoStack();
  private readonly sent = new Set<string>();
  private readonly takenBack = new Set<string>();
  /** Undos and redos on their way, in order, with what they are about. The last one says how it looks meanwhile. */
  private readonly undoing = new Map<string, { origin: string; isUndo: boolean }>();
  /** What the director has the caret in, counted because two fields can be in one entity. */
  private readonly pinned = new Map<string, number>();
  /** Goes up when undo or a choice of his replaces a field's text, even under the caret. */
  private readonly replaced = new Map<string, number>();
  private readonly pauseMs: number;
  private pauseTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private meta: Meta | null = null;

  private constructor(options: StoreOptions, disk: Disk | null, lines: LineDisk | null) {
    this.api = options.api;
    this.disk = disk;
    this.pauseMs = options.pauseMs ?? 700;
    this.replica = new Replica(
      () => this.outbox.waiting,
      (id) => this.inUse(id),
    );
    this.settings = new StudioSettings({ api: options.api, key: `${options.database}.settings`, onChange: () => this.replica.poke(), onProblem: (words) => this.say(words) });
    this.providers = new StudioProviders({ api: options.api, onChange: () => this.replica.poke(), onProblem: (words) => this.say(words) });
    this.tools = new StudioTools({ api: options.api, key: `${options.database}.voices-off`, onChange: () => this.replica.poke(), onProblem: (words) => this.say(words) });
    this.mirror = new Saver(disk);
    this.outbox = new Outbox({
      database: options.database,
      disk,
      api: options.api,
      replica: this.replica,
      history: this.history,
      say: (text) => this.say(text),
      onAccepted: (pending, entities, landed) => this.onAccepted(pending, entities, landed),
      // Kept like any other copy. The event about it will not be written, because it says nothing new.
      onServerCopies: (entities) => this.take(entities),
      onUndoRefused: ({ id }) => this.undoing.delete(id),
      readAgain: (ops) => this.sync.readAgain([...this.projectsOf(ops)]),
      isCurrent: () => this.sync.isCurrent(),
    });
    const { outbox } = this;
    this.typed = new TypedLines({ database: options.database, disk: lines, owner: outbox.owner, whenSaved: (work) => outbox.whenSaved(work) });
    this.sync = new Sync(this, options.api);
    this.uploads = new Uploads(this, disk);
  }

  /** Loads what this device already has. Nothing here waits for the network. */
  static async open(options: StoreOptions): Promise<Store> {
    const { database } = options;
    const [disk, lines] = await Promise.all([Disk.open(database).catch(() => null), LineDisk.open(database).catch(() => null)]);
    const store = new Store(options, disk, lines);
    const saved = await disk?.load().catch(() => null);
    if (saved) {
      store.meta = saved.meta;
      if (saved.meta) options.api.epoch = saved.meta.epoch ?? 0;
      store.replica.accept(saved.entities);
    }
    await store.outbox.restore(saved?.outbox ?? []);
    // What was not sent before the page closed can still be undone.
    const { waiting } = store.outbox;
    for (const each of waiting) if (each.revertOf === undefined && !waiting.some(({ revertOf }) => revertOf === each.id)) store.record(each);
    if (saved) store.uploads.restore(saved.uploads);
    return store;
  }

  /** False when the device refuses to keep edits, so that only this window has them. */
  get durable(): boolean {
    return this.outbox.durable;
  }

  /** The studio has a newer page than this one. Its copies stay in this page from now on, because they may lack fields it doesn't know. */
  isOutdated = false;

  outdate(): void {
    this.isOutdated = true;
    this.replica.poke();
  }

  /** Something he did waits for the newer page. */
  get isHoldingBack(): boolean {
    return this.isOutdated && this.outbox.waiting.some((each) => each.state === "ready" && isWhole(each));
  }

  /** Goes online. */
  start(): void {
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", this.outbox.protect);
      window.addEventListener("storage", this.outbox.onStorage);
      window.addEventListener("online", this.wake);
      window.addEventListener("offline", this.sleep);
      document.addEventListener("visibilitychange", this.onVisibility);
    }
    void this.sync.run();
    void this.outbox.drain();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.pauseTimer);
    this.sync.stop();
    this.outbox.close();
    this.typed.close();
    this.mirror.close();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.outbox.protect);
      window.removeEventListener("storage", this.outbox.onStorage);
      window.removeEventListener("online", this.wake);
      window.removeEventListener("offline", this.sleep);
      document.removeEventListener("visibilitychange", this.onVisibility);
    }
    this.disk?.close();
  }

  // Reading

  subscribe = (listener: () => void): (() => void) => this.replica.subscribe(listener);

  get<K extends Kind>(kind: K, id: string | null | undefined): EntityOf<K> | undefined {
    const entity = id ? this.replica.get(id) : undefined;
    return entity?.kind === kind ? (entity as EntityOf<K>) : undefined;
  }

  list<K extends Kind>(kind: K, projectId?: string | null): EntityOf<K>[] {
    return this.replica.list(kind, projectId);
  }

  /** True once everything in a project is on this device. */
  hasProject(id: string): boolean {
    if (this.meta?.projects.includes(id)) return true;
    // One made here and not sent yet has nothing to fetch.
    return this.outbox.waiting.some(({ ops }) => ops.some((op) => op.op === "create" && op.id === id));
  }

  /** Whether an edit in this project is still on its way. One that waits for his choice doesn't count. */
  isSending(projectId: string): boolean {
    const isInside = (id: string) => id === projectId || this.replica.peek(id)?.projectId === projectId;
    return this.outbox.waiting.some(({ held, ops }) => !held && !isGlance(ops) && ops.some((op) => isInside(op.id)));
  }

  /** Something he made or brought back that the studio hasn't heard of, so nothing can be put in it there yet. */
  isUnsent(id: string): boolean {
    return this.outbox.waiting.some(({ ops }) => ops.some((op) => (op.op === "create" || op.op === "restore") && op.id === id));
  }

  /**
   * The revision that what he sees now will have, once the studio has every edit of his. An entity keeps the
   * studio's own number until then.
   */
  revisionOf({ id, rev }: Entity): number {
    const edits = this.outbox.waiting.filter(({ ops }) => ops.some((op) => op.op === "patch" && op.id === id) && !ops.some((op) => op.op === "create" && op.id === id));
    return rev + edits.length;
  }

  /** His changes that the studio doesn't have yet. */
  get waitingCount(): number {
    return this.outbox.waiting.filter(({ ops }) => !isGlance(ops)).length;
  }

  /** A change to this field that the director has to decide about, to show where the field is. */
  heldEdit(id: string, field: string): HeldEdit | null {
    for (const pending of this.outbox.waiting) {
      const { held, id: changeId } = pending;
      if (!held || !writes(pending, id, field)) continue;
      const why = heldReason(held);
      const match = held.fields.find((each) => each.id === id && each.field === field);
      const alsoGoes = this.alsoGoes(pending);
      if (why === "changed" && match) return { changeId, field: match, alsoGoes };
      const patch = pending.ops.find((op) => op.op === "patch" && op.id === id);
      if (patch?.op !== "patch") continue;
      const theirs: Record<string, unknown> = this.replica.serverCopy(id)?.data ?? {};
      const both = { id, field, base: patch.before[field], theirs: theirs[field], yours: patch.patch[field] };
      if (why === "deleted") return { changeId, field: both, gone: true, alsoGoes };
      if (why === "refused") return { changeId, field: both, message: held.message ?? "", alsoGoes };
    }
    return null;
  }

  private alsoGoes = ({ ops }: Pending): string[] => wordsLost(ops, (id) => this.replica.serverCopy(id));

  /** Every change that waits for the director, for showing the ones that have no field on screen. */
  lostEdits(): LostEdit[] {
    return this.outbox.waiting.flatMap((pending): LostEdit[] => {
      const { held, id: changeId } = pending;
      const id = aboutOf(pending);
      if (!held || id === undefined) return [];
      const why = heldReason(held);
      const collided = held.fields.filter((each) => !isDeletion(each) && typeof each.yours === "string");
      const words = why === "changed" && collided.length > 0 ? collided.map((each) => String(each.yours)) : wordsIn(newestOf(pending, this.outbox.waiting));
      const theirs = why === "changed" ? collided.find((each) => typeof each.theirs === "string")?.theirs : undefined;
      return [
        {
          changeId,
          id,
          entity: this.replica.peek(id),
          words,
          why,
          alsoGoes: this.alsoGoes(pending),
          isFixed: this.refusedOn(id).length > 0,
          ...(held.message !== undefined && { message: held.message }),
          ...(typeof theirs === "string" && { theirs }),
        },
      ];
    });
  }

  /**
   * Keeps an entity, and the scene and project around it, on screen while the director is writing in it,
   * even if somebody deletes it. Call it when a field gets the caret and the returned function when
   * it leaves.
   */
  pin(id: string): () => void {
    this.pinned.set(id, (this.pinned.get(id) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const count = (this.pinned.get(id) ?? 1) - 1;
      if (count > 0) this.pinned.set(id, count);
      else this.pinned.delete(id);
      this.replica.refresh(this.outbox.around([id]));
    };
  }

  /**
   * Call this before cutting or joining the text of a field. False means the words in the field are
   * not the ones here, because somebody changed them while he was in it. Then nothing may be cut: both
   * versions are kept, and the field asks which he wants. It stays false until he has chosen.
   */
  agrees(id: string, field: string, shown: string): boolean {
    const entity = this.replica.peek(id);
    if (!entity || entity.kind === "job" || entity.kind === "approval") return false;
    if (this.heldEdit(id, field)) return false;
    const data: Record<string, unknown> = entity.data;
    const current = data[field];
    const gone = this.replica.serverCopy(id)?.deleted ?? false;
    // A text field turns every line break into one kind.
    if (!gone && (typeof current === "string" ? current.replace(/\r\n?/g, "\n") : "") === shown) return true;
    this.startBurst({ kind: entity.kind, entity, field, text: shown, base: shown, current });
    this.endBurst();
    return false;
  }

  /** What the studio does not have yet of a film: nothing, something on its way, or something that waits for his decision. */
  unsentIn(projectId: string): "nothing" | "sending" | "held" {
    const its = this.outbox.waiting.filter((pending) => this.projectsOf(pending.ops).has(projectId));
    if (its.some(({ state }) => state === "held")) return "held";
    return its.length > 0 || this.uploads.waitingFor(projectId).length > 0 ? "sending" : "nothing";
  }

  /** Where something is now, if his words had to be made again under a new id. */
  movedTo = (id: string): string | undefined => this.outbox.moved.get(id);

  /** Changes when the text of a focused field may be replaced, because the director asked for it. */
  replacements(id: string, field: string): number {
    return this.replaced.get(`${id}:${field}`) ?? 0;
  }

  /** Whether something deleted elsewhere is under his caret or has words of his that were not sent. */
  private inUse(id: string): boolean {
    const { waiting, moved } = this.outbox;
    // His words are on a new one now.
    if (moved.has(id)) return false;
    // He is deleting it too, or taking back what made it. Then it is meant to go.
    if (waiting.some(({ ops }) => ops.some((op) => op.op === "delete" && op.id === id))) return false;
    const unsent = waiting.flatMap(({ ops }) =>
      ops.flatMap((op) => (op.op === "patch" && this.replica.serverCopy(op.id)?.deleted ? [op.id] : [])),
    );
    return this.outbox.around([...this.pinned.keys(), ...unsent]).has(id);
  }

  /** What he deletes himself goes, wherever his caret is. */
  private letGo(ops: readonly LocalOp[]): void {
    for (const op of ops) if (op.op === "delete") this.pinned.delete(op.id);
  }

  // Writing

  /**
   * One atomic, undoable step.
   *
   *   store.change("Split scene", (tx) => {
   *     tx.patch("scene", id, { title });
   *     tx.create("scene", { projectId, data });
   *   });
   */
  change(label: string, build: (tx: Transaction) => void, id: string = newId()): string | null {
    this.endBurst();
    const tx = new Transaction((each) => this.replica.peek(each));
    build(tx);
    // He asked for this, so the fields it names show it, even the one his caret is in.
    this.allowReplacing(tx.named);
    if (tx.ops.length === 0) {
      this.replica.poke();
      return null;
    }
    this.letGo(tx.ops);
    this.record(this.outbox.add({ id, label, ops: tx.ops, state: "ready" }));
    void this.outbox.drain();
    return id;
  }

  /**
   * He has this in front of him. `at` is when the studio did it, as it says itself, so clocks that differ
   * don't matter. It goes to his other devices, and Cmd+Z and what he is typing know nothing of it.
   */
  see(projectId: string, at: string): void {
    const project = this.get("project", projectId);
    if (!project || Date.parse(project.data.seenAt ?? "") >= Date.parse(at)) return;
    const op: LocalOp = { op: "patch", id: projectId, baseRev: project.rev, patch: { seenAt: at }, before: { seenAt: project.data.seenAt } };
    this.outbox.add({ id: newId(), label: "Look at a film", ops: [op], state: "ready" });
    void this.outbox.drain();
  }

  /** This may be a photo of somebody. ALM says so by itself, so Cmd+Z knows nothing of it. */
  markPhoto(assetId: string, id: string): void {
    if (!this.get("asset", assetId)?.data.photoOfPerson) this.quietly("Add a picture to look at", [{ id: assetId, patch: { photoOfPerson: true } }], id);
  }

  /** The film goes on showing these takes when a newer one arrives. ALM notes it by itself before it draws something again, so that Cmd+Z after that brings them back. */
  holdTakes(shown: readonly { shotId: string; takeId: string }[]): void {
    this.quietly("Keep the pictures as they were", shown.map(({ shotId, takeId }) => ({ id: shotId, patch: { pickedTakeId: takeId } })));
  }

  /** What ALM notes by itself is no step of his. */
  private quietly(label: string, patches: readonly { id: string; patch: Record<string, unknown> }[], id: string = newId()): void {
    const ops = patches.flatMap(({ id: about, patch }): LocalOp[] => {
      const entity = this.replica.peek(about);
      const data = entity?.data as Record<string, unknown> | undefined;
      return entity && data ? [{ op: "patch", id: about, baseRev: entity.rev, patch, before: Object.fromEntries(Object.keys(patch).map((field) => [field, data[field]])) }] : [];
    });
    if (ops.length === 0) return;
    this.outbox.add({ id, label, ops, state: "ready" });
    void this.outbox.drain();
  }

  /**
   * One keystroke. It joins the current burst, or starts one. `base` is the text it was typed on.
   * If the field says something else by now, both texts are kept and the director chooses. `also` is what else
   * has to change with this text, such as who a name belongs to, so one undo takes back both.
   */
  edit<K extends EditableKind>(kind: K, id: string, field: TextField<K>, text: string, base?: string, also: Record<string, unknown> = {}): void {
    const entity = this.replica.peek(id);
    if (entity?.kind !== kind) return;
    const data: Record<string, unknown> = entity.data;
    const current = data[field];
    const top = this.outbox.top(id, field);
    // Typing goes on in a change only from the words that are in it. They may be another tab's, taken
    // over while the caret was here, and then writing on would write over them.
    const others = Object.entries(also).filter(([each, value]) => !same(value, data[each] ?? null));
    const goesOn = top !== undefined && (base === undefined || base === (written(top, id, field) ?? ""));
    if (goesOn && (top.state === "held" || (top.state === "open" && top.burst === `${id}:${field}`))) {
      for (const [each, value] of others) this.outbox.rewrite(top, id, each, value, data[each]);
      this.outbox.rewrite(top, id, field, text, current);
      this.history.dropRedo();
    } else {
      this.startBurst({ kind, entity, field, text, base, current, others });
    }
    clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => this.endBurst(), this.pauseMs);
  }

  private startBurst(typed: { kind: EditableKind; entity: Entity; field: string; text: string; base: string | undefined; current: unknown; others?: [string, unknown][] }): void {
    const { kind, entity, field, text, current, others = [] } = typed;
    const { id } = entity;
    this.endBurst();
    const now = typeof current === "string" ? current : "";
    const from = typed.base ?? now;
    const gone = this.replica.serverCopy(id)?.deleted ?? false;
    const collided = from !== now;
    const data: Record<string, unknown> = entity.data;
    const before = Object.fromEntries(others.map(([each]) => [each, data[each]]));
    const op: LocalOp = { op: "patch", id, baseRev: entity.rev, patch: { ...Object.fromEntries(others), [field]: text }, before: { ...before, [field]: collided ? from : current } };
    const label = `Edit ${kind === "beat" ? "line" : kind}`;
    const pending = this.outbox.add({ id: newId(), label, ops: [op], burst: `${id}:${field}`, state: "open" });
    if (gone) this.outbox.hold(pending, [{ id, field: "deleted", base: false, theirs: true }]);
    else if (collided) this.outbox.hold(pending, [{ id, field, base: from, theirs: current, yours: text }]);
    this.record(pending);
  }

  /** Sends the text typed so far. Leaving a field calls this. */
  endBurst(): void {
    clearTimeout(this.pauseTimer);
    this.outbox.seal();
  }

  /** His changes to a cut that was approved meanwhile, when the studio said no to them. */
  private refusedOn(cutId: string): readonly Pending[] {
    const server = this.replica.serverCopy(cutId);
    if (server?.kind !== "cut" || server.data.status !== "approved" || !server.projectId || server.deleted) return [];
    const waiting = this.outbox.waiting.filter(({ ops }) => ops.some(({ id }) => id === cutId));
    // One that also did something else, or that the studio may still take, is not only about this cut.
    const isAllHere = waiting.every(({ ops, asked, held }) => (held || !asked) && ops.every((op) => op.op === "patch" && op.id === cutId));
    return isAllHere && waiting.some(({ held }) => held) ? waiting : [];
  }

  /** Lets go of those that a new version has everything of. He is asked about the others again. */
  dropRefused(cutId: string, version: DataOf<"cut">): void {
    const refused = carriedInto(version, this.refusedOn(cutId));
    this.allowReplacing(refused.flatMap(({ ops }) => fieldsOf(ops)));
    for (const each of refused) {
      this.history.forget(each.id);
      this.outbox.remove(each);
    }
    if (refused.length === 0) return;
    this.replica.poke();
    void this.outbox.drain();
  }

  /** Settles a change that waits for the director. What he turns down comes back with Cmd+Z. */
  resolve(changeId: string, choice: "yours" | "theirs"): void {
    const held = this.outbox.waiting.find((each) => each.id === changeId && each.held);
    if (!held) return;
    this.endBurst();
    this.allowReplacing(fieldsOf(held.ops));
    const projects = this.projectsOf(held.ops);
    const dropped = this.outbox.resolve(held, choice);
    if (dropped.length === 0) return;
    const ops = invert(dropped);
    this.history.record({ changeId: newId(), label: "Use the other version", author: OWNER, mine: true, projects, ops, local: true });
  }

  /** Undoes the delete that swallowed an edit, then writes the edit. */
  async bringBack(changeId: string): Promise<void> {
    const lost = this.lostEdits().find((each) => each.changeId === changeId);
    if (!lost) return;
    const { id } = lost;
    if (!this.replica.serverCopy(id)?.deleted) {
      // Something else brought it back already.
      this.resolve(changeId, "yours");
      return;
    }
    const past = await this.api.history(id).catch(() => null);
    if (!past) {
      this.say("The studio could not be reached. Your words are still here.");
      return;
    }
    this.endBurst();
    // Asking took a moment. His words may have joined an earlier change that was refused meanwhile, or he let them go.
    const lostNow = this.lostEdits().filter((each) => each.id === id);
    const now = lostNow.find((each) => each.changeId === changeId) ?? lostNow[0];
    if (!now) return;
    const [deletion] = past;
    if (deletion?.after !== null) {
      // It is not deleted there. Either somebody brought it back, or the studio has never heard of it.
      this.resolve(now.changeId, "yours");
      if (!deletion) this.outbox.makeAgain(id);
      return;
    }
    // His own change can be what deleted it, sent just before the app closed.
    this.outbox.isThere(deletion.changeId);
    // Another press, or his answer about other words in the same line, can have asked for it already.
    if (!this.outbox.restoring(id)) {
      this.outbox.add({ id: newId(), label: `Undo ${deletion.label}`, ops: [{ op: "restore", id }], state: "ready", revertOf: deletion.changeId });
    }
    this.resolve(now.changeId, "yours");
  }

  undo(): Step | null {
    const step = this.history.takeUndo(this.projectOnScreen, ({ ops }) => this.outbox.heldOn(ops)?.id ?? null);
    return this.step(step, "Undo", (undone) => this.history.pushUndone(undone));
  }

  /**
   * Takes back one change by its id, such as everything the crew did for one request. A change from
   * before this page opened is undone by the studio.
   */
  async undoChange(changeId: string): Promise<void> {
    const step = this.history.take(changeId);
    if (step) this.step(step, "Undo", (undone) => this.history.pushUndone(undone));
    else await this.revertOld(changeId);
  }

  /** Whether this change was undone here, and not put back since. */
  isTakenBack(changeId: string): boolean {
    const last = [...this.undoing.values()].findLast(({ origin }) => origin === changeId);
    return last?.isUndo ?? this.takenBack.has(changeId);
  }

  private async revertOld(changeId: string): Promise<void> {
    const result = await this.api.revert(changeId, newId());
    if (result.kind === "accepted") {
      this.takenBack.add(changeId);
      this.take(result.entities);
    } else this.say(result.kind === "refused" ? result.message : "This changed again since, so undo left it alone.");
  }

  /** Everything Cmd+Z could take back where he is, the oldest first. */
  get steps(): readonly Step[] {
    return this.history.within(this.projectOnScreen);
  }

  /** The step Cmd+Shift+Z would bring back. */
  get nextRedo(): Step | undefined {
    return this.history.nextRedo;
  }

  redo(): Step | null {
    return this.step(this.history.takeRedo(), "Redo", (step) => this.history.pushRedone(step));
  }

  private step(step: Step | undefined, verb: string, keep: (step: Step) => void): Step | null {
    this.endBurst();
    if (!step) return null;
    const origin = step.origin ?? step.changeId;
    const isUndo = verb === "Undo";
    const ops = invert(step.ops);
    this.allowReplacing(fieldsOf(ops));
    this.letGo(ops);
    const held = this.outbox.waiting.find((each) => each.id === step.changeId && each.held);
    if (held) {
      // The studio never took it, so taking it back is letting go of it here. Redo writes it again.
      const made = this.outbox.remove(held);
      this.settleUndo({ origin, isUndo });
      keep({ ...step, origin, ops: ops.filter((op) => !made.has(op.id)), local: true });
      // Something may have been waiting behind it.
      void this.outbox.drain();
      return step;
    }
    const label = `${verb} ${step.label}`;
    if (step.local) {
      this.settleUndo({ origin, isUndo });
      return this.replay({ ...step, origin }, ops, label, keep);
    }
    const pending = this.outbox.add({ id: newId(), label, ops, state: "ready", revertOf: step.changeId });
    this.undoing.set(pending.id, { origin, isUndo });
    // Somebody may have gone on since. What they did stays on screen while the studio thinks about it.
    this.outbox.catchUp(pending);
    keep({ ...step, origin, changeId: pending.id, ops: pending.ops });
    void this.outbox.drain();
    return step;
  }

  private settleUndo({ origin, isUndo }: { origin: string; isUndo: boolean }): void {
    if (isUndo) this.takenBack.add(origin);
    else this.takenBack.delete(origin);
  }

  /** Does steps again as a new change, over whatever is there now. */
  private replay(step: Step, ops: LocalOp[], label: string, keep: (step: Step) => void): Step {
    // A cut is few fields. Only what this step did is taken out of it, and what others did since stays.
    const isTaken = (op: LocalOp) => canTakeBack(op, this.replica.serverCopy(op.id));
    const takesBack = ops.some(isTaken);
    const names = new Map<string, string>();
    const fresh = ops.flatMap((op): LocalOp[] => {
      const entity = this.replica.peek(op.id);
      if (op.op === "patch" && isTaken(op)) return [{ ...op, baseRev: 0 }];
      if (op.op === "restore") {
        const there = this.replica.serverCopy(op.id);
        // It came back some other way.
        if (there && !there.deleted) return [];
        // The studio never uses an id twice, so what it has had before gets another.
        if (op.made && there) names.set(op.id, newId());
        return op.made ? [op.made] : [];
      }
      if (op.op !== "patch") return [op];
      if (!entity) return [];
      const data: Record<string, unknown> = entity.data;
      const before = Object.fromEntries(Object.keys(op.patch).map((field) => [field, data[field]]));
      return [{ ...op, before, baseRev: entity.rev }];
    });
    if (fresh.length === 0) return step;
    for (const [old, now] of names) this.outbox.moved.set(old, now);
    const pending = this.outbox.add({ id: newId(), label, ops: renamed(fresh, names), state: "ready", ...(takesBack && { takesBack }) });
    if (takesBack) this.outbox.catchUp(pending);
    keep({ ...step, changeId: pending.id, ops: pending.ops, local: false });
    void this.outbox.drain();
    return step;
  }

  private allowReplacing(fields: Iterable<string>): void {
    for (const each of fields) this.replaced.set(each, (this.replaced.get(each) ?? 0) + 1);
  }

  /**
   * Starts free work. The job is here when this resolves, before the event about it. Otherwise there is a
   * moment when he asked and nothing is on its way, and a room that looks then thinks it is over.
   */
  async startJob(job: Parameters<Api["createJob"]>[0]): Promise<void> {
    this.take(await this.api.createJob(job));
  }

  async stopJob(id: string): Promise<void> {
    this.take(await this.api.cancelJob(id));
  }

  /** Takes back all that a turn of Splicey's changed, or nothing, and then it says why. */
  async undoJob(jobId: string, changeIds: readonly string[]): Promise<string | undefined> {
    const undo = { id: newId(), changeIds };
    // One whose answer got lost is only answered again.
    let result = await this.api.undoJob(jobId, undo);
    for (let tries = 1; result.kind === "retry" && tries < UNDO_TRIES; tries += 1) {
      await new Promise((done) => setTimeout(done, 400 * tries));
      result = await this.api.undoJob(jobId, undo);
    }
    if (result.kind === "accepted" || result.kind === "conflict") this.take(result.entities);
    if (result.kind === "accepted") {
      // Cmd+Z goes on with what was before them.
      for (const changeId of changeIds) this.history.take(changeId);
      return undefined;
    }
    if (result.kind === "refused") return result.message;
    if (result.kind === "conflict") return "Some of it changed again since, so undo left all of it alone.";
    return "The studio didn’t answer. Look whether it is taken back before you try again.";
  }

  async stopRun(run: string): Promise<void> {
    this.take(await this.api.stopRun(run));
  }

  say(text: string): void {
    this.notice = { id: newId(), text };
    this.replica.poke();
  }

  // Called by Sync

  get cursor(): number | null {
    return this.meta?.cursor ?? null;
  }

  get copy(): number | string | undefined {
    return this.meta?.copy;
  }

  get projects(): readonly string[] {
    return this.meta?.projects ?? [];
  }

  get epoch(): number {
    return this.meta?.epoch ?? 0;
  }

  /** Every project this device has something of. */
  get knownProjects(): readonly string[] {
    const inside = [...this.replica.ids].flatMap((id) => {
      const copy = this.replica.serverCopy(id);
      return copy ? (copy.projectId ?? (copy.kind === "project" ? id : [])) : [];
    });
    return [...new Set([...this.projects, ...inside])];
  }

  /**
   * The studio came back from a backup. What this device has and the studio lost waits to go out again, before the
   * copies here are replaced. A crash at any point finds either the older copies or what was made of them.
   */
  async comeBack(found: Found, { isThin, taken }: { isThin: boolean; taken: Partial<Meta> }): Promise<void> {
    this.endBurst();
    const unsent = this.outbox.free;
    // The recovery before this one may not be over on this device.
    const [told, his] = [unsent.filter(({ comesBack }) => comesBack === "copy"), unsent.filter(({ comesBack }) => comesBack !== "copy")];
    const ops = unsent.flatMap((each) => each.ops);
    const copy = (id: string) => this.replica.serverCopy(id);
    const [toldOn, hisOn] = [told, his].map((changes) => (start: Entity | undefined, id: string) => layOn(start, id, changes)) as [Layered, Layered];
    const copied = (id: string) => toldOn(copy(id), id).entity;
    const drafts = toBringBack(
      {
        ids: [...this.replica.ids, ...ops.map(({ id }) => id)],
        copy,
        told: copied,
        mine: (id) => hisOn(copied(id), id).entity,
        made: (id) => applyOps(undefined, id, ops.filter((op) => op.op === "create")),
        // The studio's own word that it was deleted is not his.
        wrote: (id) => wroteOn(id, his) ?? (hisOn(copied(id), id).entity ? undefined : wroteOn(id, told)),
        undoes: (id) => unsent.findLast((each) => each.revertOf !== undefined && each.ops.some((op) => op.op === "restore" && op.id === id))?.revertOf,
        before: (layer, id) => (layer === "copy" ? toldOn(copy(id), id) : hisOn(copied(id), id)).before,
        saw: (layer, id) => (layer === "copy" ? toldOn(copy(id), id) : hisOn(copied(id), id)).saw,
        isThin,
      },
      found,
    );
    this.outbox.startOver(drafts);
    this.history.startOver();
    this.sent.clear();
    this.undoing.clear();
    await this.outbox.saved();
    this.outbox.forgetRevisions(drafts);
    this.take(found.now, { ...taken, reset: true });
    await this.mirror.idle();
    this.outbox.goOn();
  }

  /** Asks whether a recovery still waits for the director. Another of their devices may have said it is fine. */
  async loadRecovery(): Promise<void> {
    const recovery = await this.api.recovery().catch(() => this.recovery);
    if (same(recovery, this.recovery)) return;
    this.recovery = recovery;
    this.replica.poke();
  }

  /** The director has seen it, so spending can be approved again. */
  async acknowledgeRecovery(): Promise<void> {
    if (!this.recovery) return;
    this.recovery = await this.api.acknowledge(this.recovery.epoch);
    this.replica.poke();
  }

  setStatus(status: SyncStatus): void {
    if (this.status === status) return;
    this.status = status;
    if (status === "live") this.wake();
    this.replica.poke();
  }

  /** Takes a sync reply. `reset` drops server copies first, for a server that started over. */
  take(entities: readonly Entity[], update: Partial<Meta> & { reset?: boolean; orEqual?: boolean } = {}): void {
    if (this.closed) return;
    const { reset = false, orEqual = false, ...meta } = update;
    this.meta = { cursor: 0, projects: [], ...this.meta, ...meta };
    this.api.epoch = this.epoch;
    let newer: Entity[] = [];
    // What his waiting edits are about stays, or his words would have nothing to show them on. It counts
    // as older than anything the studio says, whose revisions may have started lower again.
    // Something that a waiting change makes needs no older copy.
    const waiting = this.outbox.waiting.flatMap(({ ops }) => ops);
    const isMade = (id: string) => waiting.some((op) => op.op === "create" && op.id === id);
    const needed = reset ? waiting.flatMap(({ id }) => (isMade(id) ? [] : (this.replica.serverCopy(id) ?? []))) : [];
    this.replica.batch(() => {
      if (reset) this.replica.clear();
      newer = this.replica.accept(entities, orEqual);
      newer.push(...this.replica.accept(needed.filter(({ id }) => !this.replica.serverCopy(id)).map((each) => ({ ...each, rev: 0 }))));
      this.outbox.rebaseOnto(newer);
    });
    // A late answer can hold older copies. On disk they would come back at the next launch.
    if (!this.isOutdated) this.mirror.queue({ entities: newer, meta: this.meta, reset, ...(orEqual && { orEqual: newer.map(({ id }) => id) }) });
    this.replica.poke();
    // What waited for a whole copy can go.
    if (meta.copy) void this.outbox.drain();
  }

  takeEvent(event: ChangeEvent, entities: readonly Entity[]): void {
    const mine = this.sent.has(event.changeId) || this.outbox.waiting.some((each) => each.id === event.changeId);
    if (!mine && event.author.type === "agent" && !entities.some(isWork)) {
      const ops = entities.flatMap((entity) => {
        // Files and jobs come and go behind the work. They are not a step he could want back.
        if (entity.kind === "asset" || entity.kind === "job") return [];
        const before = this.replica.serverCopy(entity.id);
        return entity.rev > (before?.rev ?? 0) && isSeen(entity, before) ? opsBetween(before, entity).filter((op) => !isUpkeep(op)) : [];
      });
      const projects = new Set(entities.flatMap(({ projectId, id, kind }) => projectId ?? (kind === "project" ? id : [])));
      if (ops.length > 0 && !isFirstCut(ops)) {
        this.history.record({ changeId: event.changeId, label: event.label, author: event.author, mine: false, projects, ops });
      }
    }
    // A project first heard of here has no older entities to fetch.
    const born = entities.filter((entity) => entity.kind === "project" && entity.rev === 1).map((entity) => entity.id);
    const projects = [...new Set([...this.projects, ...born])];
    this.take(entities, { cursor: Math.max(event.seq, this.cursor ?? 0), projects });
  }

  /** Runs once every change so far would survive a crash. */
  whenSaved(work: () => void): void {
    this.outbox.whenSaved(work);
  }

  /** Resolves when every edit so far is on disk. */
  async saved(): Promise<void> {
    await this.mirror.idle();
    await this.outbox.saved();
  }

  private onAccepted(pending: Pending, entities: readonly Entity[], landed: () => void): void {
    const undo = this.undoing.get(pending.id);
    if (undo) this.settleUndo(undo);
    this.undoing.delete(pending.id);
    this.sent.add(pending.id);
    // Only the last few can still come back as an event.
    const [oldest] = this.sent;
    if (oldest !== undefined && this.sent.size > SENT_KEPT) this.sent.delete(oldest);
    const born = pending.ops.flatMap((op) => (op.op === "create" && op.kind === "project" ? [op.id] : []));
    if (this.meta && born.length > 0) {
      this.meta = { ...this.meta, projects: [...new Set([...this.meta.projects, ...born])] };
      if (!this.isOutdated) this.mirror.queue({ meta: this.meta });
    }
    // From a page that is outdated no copy gets on this device, so the change itself stays there. The next
    // page has his words from it, and sends it again, which does no harm.
    if (!this.isOutdated) {
      this.mirror.queue({ entities });
      this.mirror.whenLanded(landed);
    }
    this.outbox.rebaseOnto(this.replica.accept(entities));
  }

  private projectsOf(ops: readonly LocalOp[]): Set<string> {
    const projects = new Set<string>();
    for (const { id } of ops) {
      const entity = this.replica.peek(id);
      if (entity) projects.add(entity.projectId ?? entity.id);
    }
    return projects;
  }

  private record({ id, label, ops }: Pending): void {
    this.history.record({ changeId: id, label, author: OWNER, mine: true, projects: this.projectsOf(ops), ops });
  }

  private readonly wake = () => {
    this.sync.wake();
    this.outbox.wake();
    void this.uploads.run();
  };

  private readonly sleep = () => this.sync.drop();

  private readonly onVisibility = () => {
    if (document.visibilityState === "hidden") {
      this.endBurst();
      this.outbox.protect();
    } else {
      this.wake();
    }
  };
}

type Fields = Record<string, unknown>;
type Layered = (start: Entity | undefined, id: string) => { entity: Entity | undefined; before: Fields; saw: Fields | undefined };

/** Some changes on top of a copy, what each field said when he first changed it, and what he saw when he deleted it. */
function layOn(start: Entity | undefined, id: string, changes: readonly Pending[]): ReturnType<Layered> {
  let entity = start;
  let before: Fields = {};
  let saw: Fields | undefined;
  for (const each of changes) {
    // The studio has what he made already, and only its answer never came. The copy may have more in it by now. What
    // was made again after a recovery can have come from another device, so then nobody has seen the two side by side.
    const isThere = (op: LocalOp) => op.op === "create" && op.id === id && entity !== undefined;
    const steps = fitted(each, id, entity).filter((op) => !isThere(op) || each.comesBack !== undefined);
    for (const op of steps) {
      if (op.op === "patch" && op.id === id) before = { ...op.before, ...before };
      if (op.op === "create" && isThere(op)) before = { ...Object.fromEntries(Object.keys(op.data).map((field) => [field, undefined])), ...before };
      if (op.op === "delete" && op.id === id) {
        // An undo of something new didn't look at it again.
        const seen = Object.keys(op.seen).length > 0 ? op.seen : op.made?.data;
        saw = Object.fromEntries(Object.entries({ ...seen, ...before }).filter(([, value]) => value !== undefined));
      }
    }
    entity = applyOps(entity, id, steps, each.at);
  }
  return { entity, before, saw };
}

/**
 * Everything he wrote in one thing and didn't take back, as one step that was made on no copy of the studio's. Undefined
 * when that is nothing, or when he let go of the thing itself.
 */
function wroteOn(id: string, changes: readonly Pending[]): LocalOp | undefined {
  let isGone = false;
  const before: Fields = {};
  const patch: Fields = {};
  for (const { ops, revertOf } of changes) {
    for (const op of ops) {
      if (op.id !== id || op.op === "create" || isGlance([op])) continue;
      if (op.op !== "patch") {
        isGone = op.op === "delete";
        continue;
      }
      for (const [field, value] of Object.entries(op.patch)) {
        // What he only undid is from before all this.
        if (revertOf !== undefined && !(field in patch)) continue;
        if (!(field in patch)) before[field] = op.before[field];
        patch[field] = value;
      }
    }
  }
  const left = Object.keys(patch).filter((field) => !same(patch[field] ?? null, before[field] ?? null));
  if (isGone || left.length === 0) return undefined;
  const pick = (from: Fields): Fields => Object.fromEntries(left.map((field) => [field, from[field]]));
  return { op: "patch", id, baseRev: 0, patch: pick(patch), before: pick(before) };
}

/**
 * A step on a cut has the whole cut in it, as it was then. What others did since would go if it were laid on top as it
 * is, so it is put together with that. Where both changed the same thing, what the studio had only told this device
 * goes over nothing. It stays as it was made, so that it collides and he is asked.
 */
function fitted({ ops, revertOf, takesBack, comesBack }: Pending, id: string, now: Entity | undefined): readonly LocalOp[] {
  if (!now) return ops;
  return ops.map((op) => {
    if (op.id !== id || op.op !== "patch" || !canTakeBack(op, now)) return op;
    const step = structuredClone({ ...op, baseRev: 0 });
    const ties = mergeOnto(step, now, now.data, takesBack ?? revertOf !== undefined) ?? [];
    return comesBack === "copy" && ties.length > 0 ? op : step;
  });
}

/** The fields some steps write, as `id:field`. */
const fieldsOf = (ops: readonly LocalOp[]): string[] =>
  ops.flatMap((op) => (op.op === "patch" ? Object.keys(op.patch).map((field) => `${op.id}:${field}`) : []));
