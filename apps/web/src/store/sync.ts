import type { Api, EventHandlers } from "./api";
import { codeOf } from "./code";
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
        this.store.setStatus("live");
        if (this.store.cursor === null) await this.fill();
        else if (this.store.copy !== copyMark()) void this.renew();
        void this.keepFilling();
        const handlers: EventHandlers = {
          onChange: this.store.takeEvent.bind(this.store),
          onReset: () => this.catchUp(),
          onSettings: () => void this.store.settings.load(),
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
    const { seq, entities } = await this.api.sync("studio");
    this.store.take(entities, { cursor: seq, copy: copyMark() });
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

  private async readAll(): Promise<boolean> {
    const all = this.store.projects.map((project) => this.api.sync({ project }, FROM_THE_START));
    const reads = [this.api.sync("studio", FROM_THE_START), ...all].map(async (read) => this.store.take((await read).entities, { orEqual: true }));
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
        const { entities } = await this.api.sync({ project: id });
        this.store.take(entities, { projects: [...this.store.projects, id], orEqual: true });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, fetchNext));
  }

  /** The gap was too long to replay, so ask what changed in each place. */
  private async catchUp(): Promise<void> {
    const since = this.store.cursor ?? 0;
    const studio = await this.api.sync("studio", since);
    if (studio.seq < since) {
      const fresh = await this.api.sync("studio");
      this.store.take(fresh.entities, { reset: true, cursor: fresh.seq, projects: [], copy: copyMark() });
    } else {
      for (const project of this.store.projects) {
        const { entities } = await this.api.sync({ project }, since);
        this.store.take(entities);
      }
      this.store.take(studio.entities, { cursor: studio.seq });
    }
    await this.fillProjects();
  }
}
