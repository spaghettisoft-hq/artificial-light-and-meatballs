import { setTimeout as sleep } from "node:timers/promises";
import type { DataOf, PatchOf } from "../../../web/src/protocol/index.ts";
import type { JobContext } from "../job.ts";
import type { Writes } from "../writes.ts";
import { WRITERS } from "./cast.ts";

type Pitch = DataOf<"pitch">;

/** Often enough to look like typing, and rare enough that history isn't all pitches. */
const SHOW_EVERY_MS = 900;

/** Puts a pitch in the app while it is being written, never two writes at a time. */
export class Card {
  private readonly ctx: JobContext;
  private readonly id: string;
  private readonly writes: Writes;
  private readonly read: (part: unknown) => PatchOf<"pitch"> | undefined;
  private latest: PatchOf<"pitch"> | undefined;
  private writing: Promise<void> = Promise.resolve();
  private isBusy = false;
  private readonly over = new AbortController();

  /** `read` makes what can be shown of an answer that is still being written, or nothing. */
  constructor(ctx: JobContext, id: string, read: (part: unknown) => PatchOf<"pitch"> | undefined) {
    this.ctx = ctx;
    this.id = id;
    this.read = read;
    this.writes = ctx.writes.signedBy(WRITERS);
  }

  show(part: unknown): void {
    const read = this.over.signal.aborted ? undefined : this.read(part);
    if (!read) return;
    this.latest = read;
    if (this.isBusy) return;
    this.isBusy = true;
    // Showing is a courtesy. Only the finished pitch has to land.
    this.writing = this.keepShowing().catch(() => undefined).finally(() => (this.isBusy = false));
  }

  async finish(patch: PatchOf<"pitch">): Promise<void> {
    // It is done now, and not when the pause between two showings is over.
    this.over.abort();
    await this.writing;
    await this.put(patch);
  }

  private async keepShowing(): Promise<void> {
    while (this.latest && !this.over.signal.aborted) {
      const { latest } = this;
      this.latest = undefined;
      await this.put(latest);
      await sleep(SHOW_EVERY_MS, undefined, { signal: AbortSignal.any([this.ctx.signal, this.over.signal]) });
    }
  }

  /** What he kept is read again every time, because his words outlive a writer who starts over. */
  private async put(patch: PatchOf<"pitch">): Promise<void> {
    const { projectId } = this.ctx;
    // A second run writes other words, so no two of these may share a name.
    await this.writes.edit(crypto.randomUUID(), { kind: "pitch", id: this.id, projectId }, "Wrote a pitch", (now) => {
      const kept = now.lines.filter((line) => line.kept);
      return { ...patch, ...(patch.lines && { lines: withKept(patch.lines, kept) }) };
    });
  }
}

/** The new lines, with every one he kept still in its place, word for word. */
export function withKept(lines: Pitch["lines"], kept: Pitch["lines"]): Pitch["lines"] {
  const his = new Map(kept.map((line) => [line.id, line]));
  const merged = lines.map((line) => {
    const old = his.get(line.id);
    his.delete(line.id);
    // A line that was still being written when he kept it may grow. It may not become another one.
    return old && !line.text.startsWith(old.text) ? old : { ...line, kept: old !== undefined };
  });
  return [...merged, ...his.values()];
}
