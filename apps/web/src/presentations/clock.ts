/** A day-old clock is not this rehearsal's. */
const STALE_MS = 6 * 60 * 60 * 1000;

type Saved = {
  /** `Date.now()` when it was last started, or null while it stands still. */
  startedAt: number | null;
  /** Milliseconds from before that. */
  before: number;
  /** The slide that was up when it started, so joining halfway is not being ahead. */
  from: string | null;
  /** The slide he was on last. */
  slide?: string;
};

/** Counts how long he has been talking. A reload in the middle of a talk does not lose it. */
export class TalkClock {
  private state: Saved = { startedAt: null, before: 0, from: null };
  private readonly key: string;

  constructor(projectId: string) {
    this.key = `alm.talk.${projectId}`;
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.key) ?? "null") as Saved | null;
      if (saved && (saved.startedAt === null || Date.now() - saved.startedAt < STALE_MS)) this.state = saved;
    } catch {
      // Without storage it starts at zero.
    }
  }

  get isRunning(): boolean {
    return this.state.startedAt !== null;
  }

  get hasStarted(): boolean {
    return this.isRunning || this.state.before > 0;
  }

  get from(): string | null {
    return this.state.from;
  }

  /** Where he was when the page went away in the middle of a talk. */
  get slide(): string | undefined {
    return this.isRunning ? this.state.slide : undefined;
  }

  visit(slide: string | undefined): void {
    if (slide === this.state.slide) return;
    const { slide: _, ...rest } = this.state;
    this.save(slide === undefined ? rest : { ...rest, slide });
  }

  get seconds(): number {
    const { startedAt, before } = this.state;
    return (before + (startedAt === null ? 0 : Date.now() - startedAt)) / 1000;
  }

  start(click: string): void {
    if (this.isRunning) return;
    this.save({ ...this.state, startedAt: Date.now(), from: this.state.from ?? click });
  }

  pause(): void {
    this.save({ ...this.state, startedAt: null, before: this.seconds * 1000 });
  }

  /** Back to zero. One that is running goes on from there. */
  reset(click: string): void {
    this.save(this.isRunning ? { ...this.state, startedAt: Date.now(), before: 0, from: click } : { ...this.state, startedAt: null, before: 0, from: null });
  }

  private save(state: Saved): void {
    this.state = state;
    try {
      sessionStorage.setItem(this.key, JSON.stringify(state));
    } catch {
      // A private window may refuse. It still counts.
    }
  }
}
