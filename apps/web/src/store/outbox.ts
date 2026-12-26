import { type Entity, type FieldConflict, idFrom, newId } from "../protocol";
import type { Api, SendResult } from "./api";
import { isGlance, isWhole, applyOps, type LocalOp, type Pending, rebase, rebaseStep, toRequest } from "./changes";
import type { Disk } from "./disk";
import { buildsOn, foldLater, heldReason, isBlocked, isDeletion, mentions, topOf, wordsIn, writeInto, writes } from "./held";
import {
  clearJournals,
  hasLocks,
  holdOwner,
  journalOwner,
  openOwners,
  readJournals,
  takingOver,
  whenGone,
  writeJournal,
} from "./journal";
import { canTakeBack, isMerged, isTakenBack, mergedFields, mergeOnto, type Tie, tieLine } from "./merge";
import { same } from "./same";
import { clash, type Draft } from "./recovery";
import type { Replica } from "./replica";
import { Saver } from "./saver";
import type { UndoStack } from "./undo";

type Settled = Exclude<SendResult, { kind: "retry" | "reused" }>;
type Refusal = Extract<SendResult, { kind: "conflict" | "refused" }>;

export type OutboxHost = {
  database: string;
  disk: Disk | null;
  api: Api;
  replica: Replica;
  history: UndoStack;
  /** Tells the director something in one sentence. */
  say: (text: string) => void;
  /** The studio took a change and answered with these entities. `landed` runs once they are on disk. */
  onAccepted: (pending: Pending, entities: readonly Entity[], landed: () => void) => void;
  onServerCopies: (entities: readonly Entity[]) => void;
  /** The studio would not undo or redo something, so it is as it was. */
  onUndoRefused: (pending: Pending) => void;
  /** Reads again what the studio has of these. It throws when the studio can't be asked. */
  readAgain: (ops: readonly LocalOp[]) => Promise<void>;
  /** Whether this page's code and its copies are those of the studio's release. */
  isCurrent: () => Promise<boolean | "unknown">;
};

/**
 * Every change the studio has not taken yet, in order. A change is on this device before it is
 * sent, leaves only when the studio has it, and is never dropped while it has the director's words in it.
 */
export class Outbox {
  waiting: Pending[] = [];

  /** This tab. */
  readonly owner = newId();
  private readonly saver: Saver;
  private readonly releaseOwner: () => void;
  private readonly watched = new Set<string>();
  private readonly closing = new AbortController();
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private sending = false;
  /** Nothing goes out while the copies here are replaced after a recovery. */
  private isPaused = false;
  /** The copies here are still those from before a recovery, and nothing may be put on top of their revisions. */
  private isOnOldCopies = false;
  /** Goes up at a recovery. An answer to what was sent before it says nothing about the studio there is now. */
  private era = 0;
  private journaled = true;
  /** The last place in the queue that this tab gave to anything. */
  private lastPlace = 0;
  /** What was made again, and its new id. The caret follows it. */
  readonly moved = new Map<string, string>();
  /** Closed tabs whose journals this one has read and still has to put in IndexedDB. */
  private readonly inherited = new Set<string>();

  constructor(private readonly host: OutboxHost) {
    this.saver = new Saver(host.disk, () => {
      this.protect();
      this.dropJournals();
      host.replica.poke();
    });
    this.releaseOwner = holdOwner(this.owner);
    // Finds out now whether this browser keeps anything, and not at the first keystroke.
    this.journaled = writeJournal(host.database, this.owner, []);
  }

  /** False when edits are only in this window's memory, because the device refuses to store them. */
  get durable(): boolean {
    return (this.host.disk !== null && !this.saver.failing) || this.journaled;
  }

  saved(): Promise<void> {
    return this.saver.idle();
  }

  /** Runs once every change so far is really on this device, however long that takes. */
  whenSaved(work: () => void): void {
    if (this.host.disk) this.saver.whenLanded(work);
    else work();
  }

  close(): void {
    this.closing.abort();
    clearTimeout(this.retryTimer);
    this.saver.close();
    this.releaseOwner();
  }

  // After a recovery

  /**
   * What could go out now. The rest is what he has to decide about, and what he did on top of that, which only makes
   * sense behind it.
   */
  get free(): Pending[] {
    return this.waiting.filter((each) => each.state !== "held" && !isBlocked(each, this.waiting));
  }

  /**
   * Puts what this device has and the studio lost in the place of what could go out, which is part of it. The rest
   * stays. Nothing goes out until `goOn`.
   */
  startOver(drafts: readonly Draft[]): void {
    this.era += 1;
    this.isPaused = true;
    this.isOnOldCopies = true;
    clearTimeout(this.retryTimer);
    const old = this.free;
    const held = this.waiting.filter((each) => !old.includes(each));
    const versions = new Map(this.waiting.map(({ id, version }) => [id, version]));
    const at = new Date().toISOString();
    // The same one may be here from before a crash.
    const added = drafts.filter(({ id }) => !held.some((each) => each.id === id)).map((draft): Pending => ({ ...draft, n: 0, owner: this.owner, version: versions.get(draft.id) ?? 0, at }));
    this.waiting = [...added, ...held];
    this.renumber(added, old.filter(({ id }) => !added.some((each) => each.id === id)));
    this.host.replica.refresh(this.around([...old, ...added].flatMap(({ ops }) => ops.map(({ id }) => id))));
  }

  /**
   * The next copies are from after the recovery, where a revision of the same number can be something else. So
   * whatever was made on an older one has none, until its words fit onto what is there now. That is also what he did
   * since `startOver`, while the disk was busy.
   */
  forgetRevisions(drafts: readonly Draft[]): void {
    this.isOnOldCopies = false;
    const made = this.waiting.filter(({ id, state }) => state !== "held" && !drafts.some((draft) => draft.id === id));
    for (const each of made) {
      for (const op of each.ops) if ("baseRev" in op) op.baseRev = 0;
      this.save(each);
    }
  }

  goOn(): void {
    this.isPaused = false;
    void this.drain();
  }

  /** Saves these, and any other whose place in the queue is another one now, in one write with what goes. */
  private renumber(changed: readonly Pending[], gone: readonly Pending[]): void {
    const moved = this.waiting.filter((each, index) => {
      const isMoved = each.n !== index + 1;
      each.n = index + 1;
      return isMoved || changed.includes(each);
    });
    for (const each of moved) each.version += 1;
    for (const each of changed) replaces(each, gone);
    this.saver.queue({ save: moved, remove: gone.map(({ id }) => id) });
    this.protect();
  }

  /**
   * The studio wouldn't take all that he had back at once. Each thing goes by itself, so that only what it won't take
   * has to wait for him. What another device brought back first is there already. If it was deleted there since, he is
   * asked. False when there is nothing to split.
   */
  private split(pending: Pending): boolean {
    const { asked: _, ...rest } = pending;
    const parts = pending.ops.flatMap((op): Pending[] => {
      const part: Pending = { ...rest, id: idFrom(`${pending.id}/${op.id}`), ops: [op], version: 0 };
      const there = op.op === "create" ? this.host.replica.serverCopy(op.id) : undefined;
      // One of revision 0 is only kept here for his words to show on.
      if (op.op !== "create" || !there || there.rev === 0) return [part];
      const both = clash({ id: op.id, data: op.data as Entity["data"] }, there);
      return both ? [{ ...part, ...both }] : [];
    });
    if (pending.ops.length === 1 && parts[0]?.ops[0] === pending.ops[0]) return false;
    this.host.history.forget(pending.id);
    this.waiting = this.waiting.flatMap((each) => (each === pending ? parts : [each]));
    this.renumber(parts, [pending]);
    this.catchUp(pending);
    this.refresh(pending);
    return true;
  }

  // Adding and changing

  add(entry: Pick<Pending, "id" | "label" | "ops" | "state"> & Partial<Pending>): Pending {
    // Never a place that was somebody's before. The page can die before the disk hears that that one is gone, and
    // then both are there, with nothing else to say which came first.
    const n = Math.max(this.lastPlace, ...this.waiting.map((each) => each.n)) + 1;
    this.lastPlace = n;
    const pending: Pending = { ...entry, n, owner: this.owner, version: 0, at: new Date().toISOString() };
    for (const op of pending.ops) this.ownUp(op);
    this.waiting.push(pending);
    this.save(pending);
    this.refresh(pending);
    return pending;
  }

  /**
   * He writes on what is on his screen. With an earlier change of his still on top, that can be older than what the
   * studio says by now, and then this step is not made on the studio's copy. It gets a base when the two agree. That
   * goes for deleting too, or it would take words along that he never saw.
   */
  private ownUp(op: LocalOp): void {
    const copy = this.host.replica.serverCopy(op.id);
    if (!copy || op.op === "create" || op.op === "restore") return;
    const now: Record<string, unknown> = copy.data;
    const isWhatHeSaw = op.op === "delete" ? same(now, op.seen) : Object.keys(op.patch).every((field) => same(now[field], op.before[field]));
    if (!isWhatHeSaw) op.baseRev = 0;
  }

  /** Changes a field inside a change that is still here, for typing that continues. */
  rewrite(pending: Pending, id: string, field: string, value: unknown, before: unknown): void {
    writeInto(pending, id, field, value, before);
    pending.at = new Date().toISOString();
    this.save(pending);
    this.refresh(pending);
  }

  /** Ends the typing burst, if there is one, so that it can go. */
  seal(): void {
    const open = this.waiting.find((each) => each.state === "open");
    if (!open) return;
    open.state = "ready";
    this.save(open);
    void this.drain();
  }

  hold(pending: Pending, fields: FieldConflict[], message?: string): void {
    pending.state = "held";
    pending.held = { fields, ...(message !== undefined && { message }) };
    // Later words he took back again must not come back by being folded in.
    for (const each of this.waiting.slice(this.waiting.indexOf(pending) + 1)) if (each.burst !== undefined) this.wasUndone(each);
    const { waiting, folded } = foldLater(pending, this.waiting);
    const inside = this.waiting.filter(({ id }) => folded.includes(id));
    this.waiting = waiting;
    for (const id of folded) this.host.history.detach(id);
    this.save(pending, inside);
    this.refresh(pending);
    this.host.replica.poke();
  }

  /** Drops a change. Returns what it would have made that later changes make now instead. */
  remove(pending: Pending): Set<string> {
    const made = this.handDown(pending, pending.ops);
    this.waiting = this.waiting.filter((each) => each !== pending);
    this.saver.queue({ remove: [pending.id] });
    this.protect();
    this.refresh(pending);
    return made;
  }

  /**
   * Later changes can be about something that only a dropped change would have made, such as a line he
   * cut and then wrote in. The first of them that needs it makes it, with everything he wrote.
   */
  private handDown(dropped: Pending, ops: readonly LocalOp[]): Set<string> {
    const orphans = new Map(ops.flatMap((op) => (op.op === "create" ? [[op.id, op] as const] : [])));
    const made = new Set<string>();
    for (const each of this.waiting.slice(this.waiting.indexOf(dropped) + 1)) {
      if (orphans.size === 0) break;
      // The studio works out what an undo does, so it can make nothing.
      if (each.revertOf !== undefined) continue;
      const creates: LocalOp[] = [];
      const make = (id: string): void => {
        const op = orphans.get(id);
        if (!op) return;
        orphans.delete(id);
        for (const inner of mentions(op, orphans)) make(inner);
        const data = applyOps(undefined, id, [op, ...each.ops.filter((step) => step.op === "patch")])?.data ?? op.data;
        creates.push({ ...op, data: { ...data } });
        made.add(id);
      };
      for (const op of each.ops) if (op.op !== "delete") for (const id of mentions(op, orphans)) make(id);
      // What was never made needs no deleting.
      const left = each.ops.filter((op) => !(op.op === "delete" && orphans.has(op.id)) && !(op.op === "patch" && creates.some(({ id }) => id === op.id)));
      if (creates.length === 0 && left.length === each.ops.length) continue;
      each.ops = [...creates, ...left];
      if (each.ops.length === 0) {
        this.host.history.forget(each.id);
        this.waiting = this.waiting.filter((other) => other !== each);
        this.saver.queue({ remove: [each.id] });
        continue;
      }
      this.host.history.replace(each.id, each);
      this.save(each);
    }
    return made;
  }

  /**
   * Settles a held change. "yours" sends all of it again over whatever is there now. "theirs" drops
   * what collided. Returns what was dropped, so that it can be undone.
   */
  resolve(held: Pending, choice: "yours" | "theirs"): LocalOp[] {
    if (!held.held) return [];
    const { fields } = held.held;
    const collided = (id: string, field: string) => fields.some((each) => each.id === id && each.field === field);
    // One patch can lose a field and keep the rest. Anything larger only makes sense whole.
    const partly = heldReason(held.held) === "changed" && held.ops.length === 1;
    const about = this.host.replica.serverCopy(held.ops[0]?.id ?? "");
    const aboutData: Record<string, unknown> = about?.data ?? {};
    // Only for what is put together, and only when it has a base of its own before theirs. Two versions of a title, or a clash with no common base, are one or the other.
    const mergedBack = new Set(held.comesBack === "copy" && partly && about && !about.deleted ? held.ops.flatMap((op) => (op.op === "patch" ? mergedFields(about.kind, op.before, op.patch, aboutData).filter((field) => field in op.patch && !(op.baseRev === about.rev && same(op.before[field], aboutData[field]))) : [])) : []);
    const isMergedBack = mergedBack.size > 0;
    const gone = fields.some(isDeletion);
    const isChoice = heldReason(held.held) === "changed";
    // A line he wrote in after he cut it from this one is not part of what he is asked about.
    const stays = choice === "theirs" && fields.length > 0 ? this.wroteIn(held) : new Set<string>();
    const kept = held.ops.flatMap((op): LocalOp[] => {
      if (op.op === "create" || op.op === "restore") return choice === "yours" || stays.has(op.id) ? [op] : [];
      const server = this.host.replica.serverCopy(op.id);
      const data: Record<string, unknown> = server?.data ?? {};
      if (op.op === "delete") return choice === "yours" ? [{ ...op, seen: data, baseRev: server?.rev ?? op.baseRev }] : [];
      const keep = Object.keys(op.patch).filter((field) => choice === "yours" || mergedBack.has(field) || (partly && !collided(op.id, field)));
      if (keep.length === 0) return [];
      // Choosing his words over theirs means over what is there now. Bringing something back does not:
      // it may hold other words by then, and he has not seen those. Trying again what was refused doesn't either, because
      // he was only told why. Two versions of a cut are put together either way.
      const seen = (field: string): unknown => (server && isChoice && !mergedBack.has(field) ? data : op.before)[field];
      return [{ ...op, patch: Object.fromEntries(keep.map((field) => [field, op.patch[field]])), before: Object.fromEntries(keep.map((field) => [field, seen(field)])) }];
    });
    if (kept.length === 0) {
      this.host.history.detach(held.id);
      const made = this.remove(held);
      this.host.replica.poke();
      void this.drain();
      return held.ops.filter((op) => !made.has(op.id));
    }
    const made = this.handDown(held, held.ops.filter((op) => !kept.includes(op)));
    const next: Pending = { ...held, id: newId(), ops: kept, state: "ready", version: 0, owner: this.owner };
    delete next.held;
    delete next.wroteIn;
    // He has seen both by now, so from here on it is his like anything else.
    if (next.comesBack) next.comesBack = "his";
    // Where both changed the same thing, theirs stays then. The rest of his is still put together with it.
    if (isMergedBack && choice === "theirs") next.takesBack = true;
    if (gone && choice === "yours") {
      // It goes behind the change that brings the entity back, and ahead of other words that were lost with it.
      const lostToo = (each: Pending) => each.held?.fields.some((field) => isDeletion(field) && kept.some((op) => op.id === field.id)) ?? false;
      const others = this.waiting.filter((each) => each !== held);
      const later: Pending[] = [];
      const restores = new Set(kept.map((op) => this.restoring(op.id)));
      const start = this.waiting.indexOf(held);
      for (const each of others) {
        const follows = this.waiting.indexOf(each) > start && !each.asked && !restores.has(each) && [held, ...later].some((first) => buildsOn(each, first));
        if (lostToo(each) || follows) later.push(each);
      }
      const last = Math.max(...this.waiting.map((each) => each.n));
      [next, ...later].forEach((each, index) => (each.n = last + index + 1));
      this.waiting = [...others.filter((each) => !later.includes(each)), next, ...later];
      for (const each of later) this.save(each);
    } else {
      this.waiting = this.waiting.map((each) => (each === held ? next : each));
    }
    this.host.history.replace(held.id, next);
    for (const op of kept) {
      const server = this.host.replica.serverCopy(op.id);
      if (server && isMergedBack) this.rebaseOnto([server]);
      else if (server) rebase(next, server);
    }
    this.save(next, [held]);
    this.refresh(held);
    this.host.replica.poke();
    void this.drain();
    if (choice === "yours") return [];
    return held.ops.flatMap((op): LocalOp[] => {
      if (op.op !== "patch") return made.has(op.id) || kept.includes(op) ? [] : [op];
      if (!partly) return [op];
      return [{ ...op, patch: only(op.patch, (field) => collided(op.id, field)), before: only(op.before, (field) => collided(op.id, field)) }];
    });
  }

  /** What a change makes and he has written in since, with whatever that sits in. */
  private wroteIn({ ops, wroteIn = [] }: Pending): Set<string> {
    const creates = new Map(ops.flatMap((op) => (op.op === "create" ? [[op.id, op] as const] : [])));
    const found = new Set<string>();
    const add = (id: string): void => {
      const op = creates.get(id);
      if (!op || found.has(id)) return;
      found.add(id);
      for (const inner of mentions(op, creates)) add(inner);
    };
    for (const id of wroteIn) add(id);
    return found;
  }

  // Sending

  wake(): void {
    this.failures = 0;
    void this.adopt();
    void this.drain();
  }

  async drain(): Promise<void> {
    if (this.sending || this.closing.signal.aborted) return;
    this.sending = true;
    try {
      for (;;) {
        if (this.isPaused) return;
        const { era } = this;
        // On this device first. A crash after sending words that were never saved would resend older ones.
        await this.saver.idle();
        // After another release, what a whole field is missing would be gone. Such a change waits on this
        // device until the copy it was made from is whole again, and so does what builds on it. This asks
        // before anything is picked, because he can go on, or decide about a change, until the answer is here.
        const isCurrent = !this.waiting.some((each) => each.state === "ready" && isWhole(each)) || (await this.host.isCurrent());
        if (this.closing.signal.aborted) return;
        if (era !== this.era) continue;
        // The line can be fine otherwise, so nothing else would ask again.
        if (isCurrent === "unknown") this.tryLater();
        // One that was sent and never answered goes first. The studio may have it, and then everything else
        // has to start from there. A question can even be about what it did, so it never waits for one.
        const ready = this.waiting.filter(({ state }) => state === "ready");
        const [unanswered] = ready.filter(({ asked }) => asked).sort((a, b) => (sentAt(a) < sentAt(b) ? -1 : 1));
        const back = isCurrent === true ? [] : ready.filter(isWhole);
        const mayGo = (each: Pending) => !back.some((one) => one === each || buildsOn(each, one));
        const next = unanswered ? [unanswered].find(mayGo) : ready.find((each) => mayGo(each) && !isBlocked(each, this.waiting));
        if (!next || this.closing.signal.aborted) return;
        if (!next.asked) {
          next.asked = new Date().toISOString();
          this.save(next);
          await this.saver.idle();
          if (this.closing.signal.aborted) return;
          if (era !== this.era) continue;
        }
        const { api } = this.host;
        const bases = basesOf(next);
        const result = await (next.revertOf ? api.revert(next.revertOf, next.id) : api.send(toRequest(next)));
        if (this.closing.signal.aborted) return;
        if (era !== this.era) continue;
        if (result.kind === "retry") {
          this.tryLater();
          return;
        }
        if (result.kind === "refused" && next.comesBack) {
          // Another device may have brought some of it back first, and the refusal doesn't say so.
          const isRead = await this.host.readAgain(next.ops).then(() => true, () => false);
          if (this.closing.signal.aborted) return;
          if (era !== this.era) continue;
          if (!isRead) {
            this.tryLater();
            return;
          }
        }
        this.failures = 0;
        if (result.kind === "reused") this.rename(next);
        else this.settle(next, result, bases);
      }
    } finally {
      this.sending = false;
    }
  }

  private tryLater(): void {
    this.failures += 1;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.drain(), Math.min(15_000, 400 * 2 ** this.failures));
  }

  /** The studio turns out to have this one, though its answer never came. */
  isThere(changeId: string): void {
    const pending = this.waiting.find(({ id, state }) => id === changeId && state === "ready");
    if (!pending || pending.asked) return;
    pending.asked = true;
    this.save(pending);
  }

  private rename(pending: Pending): void {
    const old = { ...pending };
    pending.id = newId();
    delete pending.asked;
    this.host.history.replace(old.id, pending);
    for (const each of this.waiting) if (each.revertOf === old.id) each.revertOf = pending.id;
    this.save(pending, [old]);
  }

  private settle(pending: Pending, result: Settled, sent: ReadonlyMap<LocalOp, number>): void {
    const { replica } = this.host;
    delete pending.asked;
    replica.batch(() => {
      if (result.kind === "accepted") {
        this.waiting = this.waiting.filter((each) => each !== pending);
        // It stays in the outbox until the studio's copy is on disk. Sending it twice is harmless.
        this.host.onAccepted(pending, result.entities, () => this.saver.queue({ remove: [pending.id] }));
        this.catchUp(pending);
        this.refresh(pending);
        return;
      }
      if (result.kind === "conflict") this.host.onServerCopies(result.entities);
      this.catchUp(pending);
      if (result.kind === "conflict" && (this.isAhead(pending, result.fields, sent) || this.takeBackHere(pending))) return;
      this.refuse(pending, result);
    });
    replica.poke();
  }

  /** What it met has been put together with it since it was sent. Then it goes again, and nobody is asked. */
  private isAhead(pending: Pending, met: readonly FieldConflict[], sent: ReadonlyMap<LocalOp, number>): boolean {
    if (pending.revertOf !== undefined || met.length === 0) return false;
    const now = basesOf(pending);
    return met.every(({ id }) => pending.ops.every((op) => op.id !== id || ((now.get(op) ?? 0) > (sent.get(op) ?? 0) && now.get(op) === this.host.replica.serverCopy(id)?.rev)));
  }

  /**
   * The studio undoes a whole field or nothing, and a cut is few fields. What he did is taken out of what
   * is there now instead, as a change of its own. False when nothing of it is left to take back.
   */
  private takeBackHere(pending: Pending): boolean {
    const copyOf = ({ id }: LocalOp) => this.host.replica.serverCopy(id);
    if (pending.revertOf === undefined || !pending.ops.every((op) => canTakeBack(op, copyOf(op)))) return false;
    const isLeft = (op: LocalOp): boolean => {
      const copy = copyOf(op);
      return op.op === "patch" && copy !== undefined && !isTakenBack(op, copy);
    };
    if (!pending.ops.some(isLeft)) return false;
    delete pending.revertOf;
    pending.takesBack = true;
    this.save(pending);
    return true;
  }

  private refuse(pending: Pending, result: Refusal): void {
    const { history, say } = this.host;
    const drop = (text: string) => {
      this.remove(pending);
      say(text);
    };
    if (pending.revertOf || pending.takesBack) {
      history.forget(pending.id);
      this.host.onUndoRefused(pending);
      const [only, ...others] = pending.ops;
      if (only?.op === "restore" && others.length === 0 && this.makeAgain(only.id)) {
        this.remove(pending);
        return;
      }
      drop(result.kind === "refused" ? result.message : "This changed again since, so undo left it alone.");
      return;
    }
    if (this.wasUndone(pending)) return;
    if (isGlance(pending.ops)) {
      this.remove(pending);
      return;
    }
    const fields = result.kind === "conflict" ? result.fields : [];
    if (result.kind === "conflict" && fields.length > 0 && fields.every((each) => same(each.theirs, each.yours))) {
      // Both sides wrote the same thing.
      this.hold(pending, fields);
      this.resolve(pending, "theirs");
      return;
    }
    if (pending.comesBack && this.split(pending)) return;
    if (pending.comesBack || wordsIn(pending.ops).length > 0) {
      this.hold(pending, fields, result.kind === "refused" ? result.message : undefined);
      // He asked for it back while this was on its way. It goes after that, and he is not asked twice.
      if (fields.some((each) => isDeletion(each) && this.restoring(each.id))) this.resolve(pending, "yours");
      return;
    }
    // Nothing he wrote is in it, so he can see what changed and do it again.
    history.forget(pending.id);
    const deleted = pending.ops.find((op) => op.op === "delete");
    const entity = deleted && this.host.replica.serverCopy(deleted.id);
    const title = entity && "title" in entity.data ? `“${entity.data.title}”` : "This";
    if (result.kind === "refused") drop(result.message);
    else if (deleted) drop(`${title} changed just before “${pending.label}”, so it is still here.`);
    else drop(`“${pending.label}” met a newer change, so it was not done. Try it again.`);
  }

  /**
   * The studio undoes a whole step or none of it. A line that went in a join cannot come back that way
   * once the other half has changed. Then what he wrote in it is made again, in the same place, with
   * the scene around it if that is gone too.
   */
  makeAgain(id: string): boolean {
    const { history, replica } = this.host;
    const lost = replica.serverCopy(id);
    const first = this.waiting.find((each) => !isGlance(each.ops) && each.ops.some((op) => op.op === "patch" && op.id === id));
    if (!first || !lost?.deleted || lost.kind === "job" || lost.kind === "approval") return false;
    if (first.ops.some((op) => op.op === "delete" && op.id === id)) return false;
    const home = "sceneId" in lost.data && typeof lost.data.sceneId === "string" ? replica.serverCopy(lost.data.sceneId) : undefined;
    const isHomeless = home?.kind === "scene" && home.deleted;
    // Nobody has looked at the new one yet.
    const { seenAt: _, ...data }: Record<string, unknown> = applyOps(lost, id, first.ops)?.data ?? lost.data;
    first.ops = [
      ...(isHomeless ? [{ op: "create" as const, kind: home.kind, id: home.id, projectId: home.projectId, data: { ...home.data } }] : []),
      { op: "create", kind: lost.kind, id, projectId: lost.projectId, data },
      ...first.ops.filter((op) => op.id !== id),
    ];
    // The studio never uses an id twice.
    const names = new Map([id, ...(isHomeless ? [home.id] : [])].map((old) => [old, newId()]));
    for (const each of this.waiting) if (each === first || each.ops.some((op) => names.has(op.id))) this.renameIn(each, names);
    for (const each of this.waiting) history.replace(each.id, each);
    for (const [old, now] of names) this.moved.set(old, now);
    replica.refresh(this.around([...names.keys(), ...names.values()]));
    return true;
  }

  private renameIn(pending: Pending, names: ReadonlyMap<string, string>): void {
    pending.ops = renamed(pending.ops, names);
    if (pending.held) pending.held = renamed(pending.held, names);
    if (pending.wroteIn) pending.wroteIn = renamed(pending.wroteIn, names);
    const [id = "", field] = pending.burst?.split(":") ?? [];
    if (names.has(id)) pending.burst = `${names.get(id)}:${field}`;
    this.save(pending);
  }

  /** The change that will bring this back at the studio. Undoing his own unsent delete brings nothing back there. */
  restoring = (id: string): Pending | undefined =>
    this.waiting.find(
      ({ state, revertOf, ops }) => state === "ready" && ops.some((op) => op.op === "restore" && op.id === id) && !this.waiting.some((each) => each.id === revertOf && !each.asked),
    );

  /** He took this change back before it was sent. Then neither it nor its undo has anything left to do. */
  private wasUndone(pending: Pending): boolean {
    const undo = this.waiting.find((each) => each.revertOf === pending.id);
    if (!undo) return false;
    const redo = this.waiting.find((each) => each.revertOf === undo.id);
    this.remove(undo);
    if (redo) {
      this.host.history.replace(redo.id, pending);
      for (const each of this.waiting) if (each.revertOf === redo.id) each.revertOf = pending.id;
      this.remove(redo);
      return this.wasUndone(pending);
    }
    this.host.history.detach(undo.id);
    this.remove(pending);
    return true;
  }

  // Keeping

  /** Everything written that IndexedDB does not have yet goes in the journal, before anything else runs. */
  readonly protect = (): void => {
    // Once closed, what it left belongs to the next tab, which may have taken it over already.
    if (this.closing.signal.aborted) return;
    const entries = this.host.disk ? this.saver.unsaved() : this.waiting;
    this.journaled = writeJournal(this.host.database, this.owner, entries);
  };

  /** `insteadOf` goes in the same write, so the disk never has a moment with neither. */
  private save(pending: Pending, insteadOf: readonly Pending[] = []): void {
    pending.version += 1;
    replaces(pending, insteadOf);
    this.saver.queue({ save: [pending], remove: insteadOf.map(({ id }) => id) });
    this.protect();
  }

  private refresh({ ops }: Pending): void {
    const ids = ops.map((op) => op.id);
    this.host.replica.refresh(this.around(ids));
    for (const id of new Set(ids)) {
      const copy = this.host.replica.serverCopy(id);
      if (copy) this.showNow(copy);
    }
  }

  /** These entities and the ones they sit in, which stay on screen for as long as they do. */
  around(ids: Iterable<string>): Set<string> {
    const found = new Set<string>();
    const add = (id: string) => {
      if (found.has(id)) return;
      found.add(id);
      const entity = this.host.replica.peek(id) ?? this.host.replica.serverCopy(id);
      if (!entity) return;
      if (entity.projectId) add(entity.projectId);
      if ("sceneId" in entity.data && typeof entity.data.sceneId === "string") add(entity.data.sceneId);
    };
    for (const id of ids) add(id);
    return found;
  }

  /** Loads what this tab owns at the start, which is everything no other open tab does. */
  async restore(outbox: readonly Pending[]): Promise<void> {
    await takingOver(() => this.takeOver(outbox));
  }

  /** Takes over edits from tabs that closed since. */
  private async adopt(): Promise<void> {
    const { disk } = this.host;
    if (!disk || !hasLocks() || this.closing.signal.aborted) return;
    await takingOver(async () => {
      if (!this.closing.signal.aborted) await this.takeOver(await disk.outbox());
    }).catch(() => undefined);
  }

  private async takeOver(outbox: readonly Pending[]): Promise<void> {
    const { database, replica } = this.host;
    const owners = await openOwners();
    const isAlive = (owner: string) => owner === this.owner || owners.has(owner);
    const known = new Set(this.waiting.map((each) => each.id));
    const found = new Map<string, Pending>();
    const journals = readJournals(database, isAlive);
    for (const each of journals.owners) this.inherited.add(each);
    for (const owner of owners) this.watch(owner);
    const all = [...outbox, ...journals.entries].filter(({ owner }) => !isAlive(owner));
    const gone = new Set(all.flatMap(({ insteadOf = [] }) => insteadOf));
    // They go now. What took their place is sent and forgotten before long, and then nothing would keep them away.
    if (gone.size > 0) this.saver.queue({ remove: [...gone] });
    for (const pending of all) {
      if (gone.has(pending.id)) continue;
      if (!known.has(pending.id) && pending.version > (found.get(pending.id)?.version ?? -1)) found.set(pending.id, pending);
    }
    const taken = [...found.values()];
    // Each tab counts for itself, so only the time says which of two came first. Something older must
    // not cover what he wrote after it.
    if (taken.length > 0) this.waiting = inOrder([this.waiting, ...[...new Set(taken.map(({ owner }) => owner))].map((owner) => taken.filter((each) => each.owner === owner))]);
    for (const pending of taken) {
      pending.owner = this.owner;
      if (pending.state === "open") pending.state = "ready";
    }
    this.waiting.forEach((pending, index) => {
      if (pending.n === index + 1) return;
      pending.n = index + 1;
      if (known.has(pending.id)) this.save(pending);
    });
    this.rebaseOnto([...new Set(taken.flatMap(({ ops }) => ops.map(({ id }) => id)))].flatMap((id) => replica.serverCopy(id) ?? []));
    for (const pending of taken) {
      this.save(pending);
      this.refresh(pending);
    }
    await this.saver.idle();
    this.dropJournals();
    if (taken.length > 0) void this.drain();
  }

  /** Another tab wrote its journal. It may be one that opened after this one. */
  readonly onStorage = (event: StorageEvent): void => {
    const owner = journalOwner(this.host.database, event.key);
    if (owner !== null) this.watch(owner);
  };

  /** Waits for another tab to close, to take over whatever it had not sent. */
  private watch(owner: string): void {
    if (owner === this.owner || this.watched.has(owner)) return;
    this.watched.add(owner);
    whenGone(owner, this.closing.signal, () => {
      this.watched.delete(owner);
      void this.adopt();
    });
  }

  /**
   * What closed tabs left is under this tab's name now, so their journals can go. On a full disk that
   * is in its own journal. Where not even that fits, theirs are the only copies and they stay.
   */
  private dropJournals(): void {
    if (!this.durable) return;
    clearJournals(this.host.database, this.inherited);
    this.inherited.clear();
  }

  /**
   * Puts what waits on top of newer copies from the studio, wherever they came from. For some kinds that
   * merges his change with theirs. Then every later change is merged with the ones before it.
   */
  rebaseOnto(entities: readonly Entity[]): void {
    // The next ones are on their way, and then all of it is put on top of those.
    if (this.isOnOldCopies) return;
    for (const entity of entities) {
      if (isMerged(entity.kind) && !entity.deleted) this.mergeWith(entity);
      else for (const pending of this.waiting) rebase(pending, entity);
      this.showNow(entity);
    }
  }

  /**
   * He is asked about his words and what is there, with whatever of his is on its way. Both can change while he
   * thinks, and keeping his goes over what is there then. So he always sees that, or he would let go of words that he
   * was never shown.
   */
  private showNow(entity: Entity): void {
    // One of revision 0 is only kept here for his words to show on.
    if (this.isOnOldCopies || entity.deleted || entity.rev === 0) return;
    let now = entity;
    for (const pending of this.waiting) {
      if (!pending.held) {
        now = applyOps(now, entity.id, pending.ops) ?? now;
        continue;
      }
      if (heldReason(pending.held) !== "changed") continue;
      const data: Record<string, unknown> = now.data;
      const old = pending.held.fields.filter(({ id, field, theirs }) => id === entity.id && !same(theirs ?? null, data[field] ?? null));
      if (old.length === 0) continue;
      for (const each of old) each.theirs = data[each.field] ?? null;
      this.save(pending);
      this.host.replica.poke();
    }
  }

  /** Puts a change, and those behind it, on top of the studio's copies. After its answer, more may have come in. */
  catchUp({ ops }: Pick<Pending, "ops">): void {
    this.rebaseOnto([...new Set(ops.map(({ id }) => id))].flatMap((id) => this.host.replica.serverCopy(id) ?? []));
  }

  private mergeWith(entity: Entity): void {
    let now = entity;
    let hasMoved = false;
    const ties: Tie[] = [];
    for (const pending of this.waiting) {
      // Whether this is in the studio's copy already, only its answer says.
      if (pending.asked && pending.ops.some(({ id }) => id === entity.id)) break;
      let isMoved = false;
      for (const op of pending.ops) {
        if (op.id !== entity.id) continue;
        const met = op.op === "patch" ? this.mergeOne(op, pending, entity, now) : undefined;
        if (met) {
          isMoved = true;
          // Taking something back is not writing over anybody.
          if (pending.revertOf === undefined && met.length > 0) {
            ties.push(...met);
            pending.over = [...(pending.over ?? []), ...met];
          }
        } else rebaseStep(op, entity);
        now = applyOps(now, entity.id, [op]) ?? now;
      }
      if (isMoved) this.save(pending);
      hasMoved ||= isMoved;
    }
    if (hasMoved) this.host.replica.refresh([entity.id]);
    const line = tieLine(ties);
    if (line) this.host.say(line);
  }

  private mergeOne(op: Extract<LocalOp, { op: "patch" }>, { comesBack, takesBack, revertOf }: Pending, entity: Entity, now: Entity): readonly Tie[] | undefined {
    if (comesBack !== "copy") return mergeOnto(op, entity, now.data, takesBack ?? revertOf !== undefined);
    // Nobody can say whether what this device was told is newer than what is there. So where both changed the same
    // thing the step stays as it is, the studio refuses it, and he is asked.
    const tried = structuredClone(op);
    const met = mergeOnto(tried, entity, now.data);
    if (met && met.length > 0) return undefined;
    if (met) Object.assign(op, tried);
    return met;
  }

  /** The held change that one of these steps collided with. */
  heldOn(ops: readonly LocalOp[]): Pending | undefined {
    return this.waiting.find(
      (each) => each.held && ops.some((op) => op.op === "delete" ? each.ops.some(({ id }) => id === op.id) : op.op === "patch" && Object.keys(op.patch).some((field) => writes(each, op.id, field))),
    );
  }

  top(id: string, field: string): Pending | undefined {
    return topOf(this.waiting, id, field);
  }
}

/**
 * Puts the queues of several tabs together by time. In one tab only what builds on an earlier change has
 * to stay behind it. The rest goes by its own time, because writing on in one change makes that one
 * new, and not everything he did after it.
 */
function inOrder(queues: readonly (readonly Pending[])[]): Pending[] {
  const timed = queues.flatMap((queue) => {
    const placed: { pending: Pending; time: string }[] = [];
    for (const pending of queue.toSorted((a, b) => a.n - b.n)) {
      const before = placed.filter((each) => buildsOn(pending, each.pending)).map(({ time }) => time);
      placed.push({ pending, time: [pending.at, ...before].reduce((a, b) => (a > b ? a : b)) });
    }
    return placed;
  });
  return timed.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)).map(({ pending }) => pending);
}

const sentAt = ({ asked }: Pending): string => (typeof asked === "string" ? asked : "");

/** The same value with some ids in it replaced, wherever they are. */
export function renamed<T>(value: T, names: ReadonlyMap<string, string>): T {
  const swap = (each: unknown): unknown => {
    if (typeof each === "string") return names.get(each) ?? each;
    if (Array.isArray(each)) return each.map(swap);
    if (typeof each !== "object" || each === null) return each;
    return Object.fromEntries(Object.entries(each).map(([key, inner]) => [key, swap(inner)]));
  };
  // Only strings change, and each for another string.
  return swap(value) as T;
}

/** Everything in these is in this one now, and so is whatever was in those before them. */
function replaces(pending: Pending, others: readonly Pending[]): void {
  const ids = others.flatMap(({ id, insteadOf = [] }) => [id, ...insteadOf]).filter((id) => id !== pending.id);
  if (ids.length > 0) pending.insteadOf = [...new Set([...(pending.insteadOf ?? []), ...ids])];
}

/** The copy of the studio that each step was made on. */
const basesOf = ({ ops }: Pending) => new Map(ops.map((op) => [op, "baseRev" in op ? op.baseRev : 0]));

const only = (from: Record<string, unknown>, keep: (field: string) => boolean) =>
  Object.fromEntries(Object.entries(from).filter(([field]) => keep(field)));
