import type { Entity } from "../protocol";
import type { Api, EventHandlers, Synced } from "./api";
import { codeOf } from "./code";
import { isSameStudio } from "./recovery";
import type { Store } from "./store";

export type SyncStatus = "starting" | "live" | "offline";

/**
 * Raise this when copies on devices may be old, and each reads everything again at its next connection.
 * 1: until December 22, 2026 a copy that came with a refusal was not kept, and nothing asked for it again.
 */
const COPY = 1;
/** A copy is only as whole as the code that read it, which leaves out the fields it doesn't know. So each build reads its own. */
const copyMark = (): number | string => (codeOf() ? `${COPY} ${codeOf()}` : COPY);
/** A sync since something says what was deleted, and a full one does not. Nothing was ever deleted by the first change. */
const FROM_THE_START = 1;
const LONGEST_WAIT_MS = 15_000;
const OTHER_EPOCH = "The studio came back from a backup meanwhile.";
const AT_ONCE = 4;

/** Fills the replica, then follows the event stream and picks up where it left off. */
export class Sync {
  private readonly stopped = new AbortController();
  private line = new AbortController();
  private skipWait: () => void = () => undefined;
  private failures = 0;
  private isRenewing = false;
  /** The studio's release, as of the last time it was asked. */
  private release: string | undefined;

  constructor(
    private readonly store: Store,
    private readonly api: Api,
  ) {}

  stop(): void {
    this.stopped.abort();
    this.skipWait();
  }

  /** The device says it has no network, which is quicker than waiting for silence. */
  drop(): void {
    this.line.abort();
  }

  /** Tries again now instead of at the next retry. */
  wake(): void {
    this.failures = 0;
    this.skipWait();
  }

  async run(): Promise<void> {
    const { signal } = this.stopped;
    while (!signal.aborted) {
      try {
        // A proxy may hold back an event stream until its first byte, so ask something small first.
        await this.look();
        this.failures = 0;
        // From here on lines are asked for in a voice, so whether that is turned off has to be known first.
        if (!this.store.tools.now) await this.store.tools.load();
        this.store.setStatus("live");
        if (this.store.cursor === null) await this.fill();
        else if (this.store.copy !== copyMark()) void this.renew();
        void this.keepFilling();
        const handlers: EventHandlers = {
          onChange: this.store.takeEvent.bind(this.store),
          onReset: () => this.catchUp(),
          onSettings: () => {
            void this.store.settings.load();
            this.store.providers.heard();
            void this.store.loadRecovery();
          },
          onTools: () => void this.store.tools.load(),
          onSaid: (said) => this.store.said.hear(said),
          onAsk: (ask) => this.store.asks.hear(ask),
        };
        this.line = new AbortController();
        await this.api.events(this.store.cursor ?? 0, handlers, AbortSignal.any([signal, this.line.signal]));
      } catch {
        // No line to the studio. Everything still works from this device.
      }
      if (signal.aborted) return;
      this.store.setStatus("offline");
      this.failures += 1;
      const wait = Math.min(LONGEST_WAIT_MS, 300 * 2 ** this.failures);
      await new Promise<void>((done) => {
        const timer = setTimeout(done, wait);
        this.skipWait = () => {
          clearTimeout(timer);
          done();
        };
      });
    }
  }

  /** Asks which release the studio runs. After another one, this page's code or its copies can't be trusted with a whole field. */
  private async look(): Promise<void> {
    const release = await this.api.health();
    if (release !== this.release) {
      // The first answer can be from a newer studio already, when it took this page a while to reach it.
      if (await this.api.hasNewCode()) this.store.outdate();
      else if (this.release !== undefined) {
        this.store.take([], { copy: "" });
        void this.renew();
      }
    }
    this.release = release;
  }

  /** Whether an edit made here has everything the studio has. It asks each time, because a page that slept through a release hears of it last. */
  async isCurrent(): Promise<boolean | "unknown"> {
    try {
      await this.look();
    } catch {
      return "unknown";
    }
    return !this.store.isOutdated && this.store.copy === copyMark();
  }

  private async fill(): Promise<void> {
    const { seq, epoch, entities } = await this.api.sync("studio");
    this.store.take(entities, { cursor: seq, epoch, copy: copyMark() });
  }

  /**
   * After a recovery a read says nothing about the copies here, whose revisions count on from another past. The
   * event stream hears of it too, and then all of it is compared.
   */
  private async read(...asked: Parameters<Api["sync"]>): Promise<Synced> {
    const found = await this.api.sync(...asked);
    if (this.store.cursor !== null && found.epoch !== this.store.epoch) throw new Error(OTHER_EPOCH);
    return found;
  }

  /**
   * Reads everything again, deleted things too, and takes whatever is not older than the copy here. So
   * nothing he does meanwhile can go back or go away. It counts as done once every film has arrived.
   */
  private async renew(): Promise<void> {
    if (this.isRenewing) return;
    this.isRenewing = true;
    try {
      for (let wait = 1000; !(await this.readAll()); wait = Math.min(LONGEST_WAIT_MS, wait * 2)) {
        await new Promise((done) => setTimeout(done, wait));
        // Offline, the next connection starts this again.
        if (this.store.status !== "live" || this.stopped.signal.aborted) return;
      }
      this.store.take([], { copy: copyMark() });
    } finally {
      this.isRenewing = false;
    }
  }

  /** What the studio has in these projects now, and in its library, also what was deleted. */
  async readAgain(projects: readonly string[]): Promise<void> {
    const { epoch } = this.store;
    const reads = [this.api.base("studio", epoch), ...projects.map((project) => this.api.base({ project }, epoch))];
    for (const found of await Promise.all(reads)) {
      if (found.epoch !== epoch) throw new Error(OTHER_EPOCH);
      this.store.take(found.entities);
    }
  }

  private async readAll(): Promise<boolean> {
    const all = this.store.projects.map((project) => this.read({ project }, FROM_THE_START));
    const reads = [this.read("studio", FROM_THE_START), ...all].map(async (read) => this.store.take((await read).entities, { orEqual: true }));
    const done = await Promise.allSettled(reads);
    return done.every(({ status }) => status === "fulfilled");
  }

  /** A failed fetch must not wait for the event stream to break before it is tried again. */
  private async keepFilling(): Promise<void> {
    for (let wait = 1000; !this.stopped.signal.aborted; wait = Math.min(LONGEST_WAIT_MS, wait * 2)) {
      try {
        return await this.fillProjects();
      } catch {
        await new Promise((done) => setTimeout(done, wait));
        // Offline, the next connection starts this again.
        if (this.store.status !== "live") return;
      }
    }
  }

  /** Brings every project onto this device, so opening one never waits and search covers it all. */
  private async fillProjects(): Promise<void> {
    const missing = this.store.list("project").flatMap(({ id }) => (this.store.hasProject(id) ? [] : [id]));
    // The one the director is looking at comes first.
    missing.sort((a, b) => Number(b === this.store.projectOnScreen) - Number(a === this.store.projectOnScreen));
    const fetchNext = async (): Promise<void> => {
      for (let id = missing.shift(); id && !this.stopped.signal.aborted; id = missing.shift()) {
        const { entities } = await this.read({ project: id });
        this.store.take(entities, { projects: [...this.store.projects, id], orEqual: true });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, fetchNext));
  }

  /** The gap was too long to replay, so ask what changed in each place. */
  private async catchUp(): Promise<void> {
    const since = this.store.cursor ?? 0;
    const studio = await this.api.sync("studio", since);
    if (studio.epoch !== this.store.epoch || studio.seq < since) await this.compare(studio.epoch);
    else {
      for (const project of this.store.projects) {
        const { entities } = await this.read({ project }, since);
        this.store.take(entities);
      }
      this.store.take(studio.entities, { cursor: studio.seq });
    }
    await this.fillProjects();
  }

  /**
   * The studio went back in time, so this device may have what it lost. Everything is read before anything here is
   * replaced. If that fails partway, nothing has happened, and the next connection starts over.
   */
  private async compare(epoch: number): Promise<void> {
    const { api, store } = this;
    const from = store.epoch;
    const check = (found: Synced): Entity[] => {
      if (found.epoch !== epoch) throw new Error(OTHER_EPOCH);
      return found.entities;
    };
    const studio = await api.sync("studio");
    const live = check(studio).flatMap(({ kind, id }) => (kind === "project" ? [id] : []));
    // Of this epoch, that is everything as it is now, with what was deleted.
    const now = check(await api.base("studio", epoch));
    const base = check(await api.base("studio", from));
    for (const project of new Set([...live, ...store.knownProjects])) {
      now.push(...check(await api.base({ project }, epoch)));
      base.push(...check(await api.base({ project }, from)));
    }
    // Jobs and approvals are nothing that anybody could bring back, so they are only in these.
    now.push(...studio.entities);
    for (const project of live) now.push(...check(await api.sync({ project })));
    const taken = { cursor: studio.seq, epoch, projects: live, copy: copyMark() };
    if (epoch === from && !isSameStudio(store.replica.ids, base)) {
      store.take(now, { reset: true, ...taken });
      store.say("This is another studio than the one this device knew, so it shows what is there now.");
      return;
    }
    const deletions = new Map<string, string>();
    for (const { id, rev, deleted } of base) {
      const mine = store.replica.serverCopy(id);
      if (!deleted || !mine || mine.deleted || mine.rev <= rev) continue;
      const deletion = (await api.history(id)).find(({ after }) => after === null);
      if (deletion) deletions.set(id, deletion.changeId);
    }
    store.recovery = studio.recovery;
    await store.comeBack({ epoch, now, base, deletions }, { isThin: store.copy !== copyMark(), taken });
  }
}
