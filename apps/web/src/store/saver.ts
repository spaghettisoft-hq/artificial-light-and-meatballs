import type { Entity } from "../protocol";
import type { Pending } from "./changes";
import type { Batch, Meta } from "./disk";

const RETRY_MS = 1000;

type Target<E> = { write: (batch: Batch<E>) => Promise<void> };

/**
 * Writes to IndexedDB one transaction at a time. The first write starts at once and anything that
 * arrives during it goes together in the next, so a keystroke is on disk within a few milliseconds
 * and fast typing never builds a backlog.
 */
export class Saver<E extends { id: string } = Pending> {
  private entities = new Map<string, Entity>();
  private orEqual = new Set<string>();
  private save = new Map<string, E>();
  private remove = new Set<string>();
  private meta: Meta | undefined;
  private reset = false;
  private writing: E[] = [];
  private running: Promise<void> | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private landed: (() => void)[] = [];
  /** True from a refused write until one succeeds. */
  failing = false;

  constructor(
    private readonly disk: Target<E> | null,
    /** Runs when everything queued is on disk, and when a write is refused. */
    private readonly onChange: () => void = () => undefined,
  ) {}

  queue(batch: Batch<E>): void {
    if (!this.disk) return;
    if (batch.reset) {
      this.entities.clear();
      this.orEqual.clear();
      this.reset = true;
    }
    for (const entity of batch.entities ?? []) {
      // The answer to a change that was sent twice says how things were the first time.
      const queued = this.entities.get(entity.id);
      if (!queued || queued.rev <= entity.rev) this.entities.set(entity.id, entity);
    }
    for (const id of batch.orEqual ?? []) this.orEqual.add(id);
    for (const pending of batch.save ?? []) {
      this.save.set(pending.id, pending);
      this.remove.delete(pending.id);
    }
    for (const id of batch.remove ?? []) {
      this.save.delete(id);
      this.remove.add(id);
    }
    if (batch.meta) this.meta = batch.meta;
    this.start();
  }

  /** Edits that a crash right now would lose. */
  unsaved(): E[] {
    return [...new Set([...this.writing, ...this.save.values()])];
  }

  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Runs once everything queued so far is really on disk, however long that takes. */
  whenLanded(work: () => void): void {
    if (this.disk && !this.running && !this.dirty()) work();
    else this.landed.push(work);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
  }

  private start(): void {
    clearTimeout(this.retry);
    if (this.disk && !this.closed && this.dirty()) this.running ??= this.run(this.disk);
  }

  private async run(disk: Target<E>): Promise<void> {
    let batch: Batch<E> = {};
    try {
      while (this.dirty()) {
        batch = {
          entities: [...this.entities.values()],
          ...(this.orEqual.size > 0 && { orEqual: [...this.orEqual] }),
          save: [...this.save.values()],
          remove: [...this.remove],
          reset: this.reset,
          ...(this.meta && { meta: this.meta }),
        };
        this.writing = [...this.save.values()];
        this.entities.clear();
        this.orEqual.clear();
        this.save.clear();
        this.remove.clear();
        this.meta = undefined;
        this.reset = false;
        await disk.write(batch);
        this.writing = [];
      }
      this.failing = false;
      for (const work of this.landed.splice(0)) work();
      this.onChange();
    } catch {
      this.putBack(batch);
      this.failing = true;
      this.onChange();
      if (!this.closed) this.retry = setTimeout(() => this.start(), RETRY_MS);
    } finally {
      this.running = null;
      // Landing work may have queued more while this run was still the one running.
      if (!this.failing) this.start();
    }
  }

  /**
   * A refused transaction wrote nothing, so all of it waits for the next one, under anything newer.
   * Leaving any part out would let the cursor move past an edit that never reached the disk.
   */
  private putBack(batch: Batch<E>): void {
    this.writing = [];
    if (!this.reset) {
      for (const entity of batch.entities ?? []) if (!this.entities.has(entity.id)) this.entities.set(entity.id, entity);
      for (const id of batch.orEqual ?? []) this.orEqual.add(id);
      this.reset = batch.reset ?? false;
    }
    for (const pending of batch.save ?? []) {
      if (!this.save.has(pending.id) && !this.remove.has(pending.id)) this.save.set(pending.id, pending);
    }
    for (const id of batch.remove ?? []) if (!this.save.has(id)) this.remove.add(id);
    this.meta ??= batch.meta;
  }

  private dirty(): boolean {
    return this.entities.size + this.save.size + this.remove.size > 0 || this.meta !== undefined || this.reset;
  }
}
