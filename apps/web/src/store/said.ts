import type { AskEvent, SpliceySaid } from "../protocol/splicey";

/** Turns are short, and he does one at a time. */
const MOST = 20;

/**
 * What Splicey is saying right now, for each turn, because every page hears what he says on every other. It is on
 * no disk and in no sync, and comes many times a second, so it has a listener of its own.
 */
export class Said {
  private readonly turns = new Map<string, SpliceySaid>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  in = (jobId: string): SpliceySaid | undefined => this.turns.get(jobId);

  hear(said: SpliceySaid): void {
    // The newest is last, and the oldest goes.
    this.turns.delete(said.jobId);
    this.turns.set(said.jobId, said);
    const [oldest] = this.turns.keys();
    if (this.turns.size > MOST && oldest) this.turns.delete(oldest);
    for (const listener of [...this.listeners]) listener();
  }
}

/** What Splicey asks the director's page to do for him. Only one page does it, and it finds out by itself whether it is the one. */
export class Asks {
  private readonly listeners = new Set<(ask: AskEvent) => void>();

  on = (listener: (ask: AskEvent) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  hear(ask: AskEvent): void {
    for (const listener of [...this.listeners]) listener(ask);
  }
}
