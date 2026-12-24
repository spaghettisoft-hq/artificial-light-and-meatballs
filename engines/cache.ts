import { createHash } from "node:crypto";
import { mkdir, readdir, stat, utimes } from "node:fs/promises";
import { extname, join } from "node:path";
import { renameWithRetry, rmWithRetry } from "./process.ts";

/** Files named by what they were made from. Losing any of them only costs time. */
export class FileCache {
  readonly folder: string;
  private readonly making = new Map<string, Promise<string>>();

  constructor(folder: string) {
    this.folder = folder;
  }

  /** The file for a name, made by `make` if it is not here. It appears whole or not at all. */
  async get(name: string, make: (path: string) => Promise<void>): Promise<string> {
    const path = join(this.folder, name);
    const busy = this.making.get(name);
    // Whoever was making it may have been cancelled. That is no reason for this caller to fail.
    if (busy) return busy.catch(() => this.get(name, make));
    if (await this.has(name)) return path;
    const making = this.make(path, make).finally(() => this.making.delete(name));
    this.making.set(name, making);
    return making;
  }

  async has(name: string): Promise<boolean> {
    const now = new Date();
    // Touching it also marks it as used, so it is the last to go.
    return utimes(join(this.folder, name), now, now).then(() => true, () => false);
  }

  /** Deletes every file whose name starts like this, once whoever is making one has finished. */
  async drop(prefix: string): Promise<void> {
    const busy = [...this.making].filter(([name]) => name.startsWith(prefix)).map(([, making]) => making);
    await Promise.allSettled(busy);
    const names = await readdir(this.folder).catch(() => []);
    await Promise.all(names.filter((name) => name.startsWith(prefix)).map((name) => rmWithRetry(join(this.folder, name))));
  }

  /** Lets go of the files used longest ago until the rest fit. */
  async trim(mostBytes: number): Promise<void> {
    const names = await readdir(this.folder).catch(() => []);
    const files = await Promise.all(
      names.map(async (name) => {
        const path = join(this.folder, name);
        const facts = await stat(path).catch(() => undefined);
        return { path, bytes: facts?.size ?? 0, used: facts?.mtimeMs ?? 0 };
      }),
    );
    let total = files.reduce((sum, file) => sum + file.bytes, 0);
    // Anything used in the last hour may belong to a job that is still running.
    const recent = Date.now() - 3_600_000;
    for (const file of files.sort((a, b) => a.used - b.used)) {
      if (total <= mostBytes || file.used > recent) return;
      // One that somebody still has open on Windows can go next time.
      const isGone = await rmWithRetry(file.path).then(() => true, () => false);
      if (isGone) total -= file.bytes;
    }
  }

  private async make(path: string, make: (path: string) => Promise<void>): Promise<string> {
    await mkdir(this.folder, { recursive: true });
    const type = extname(path);
    const partial = `${path.slice(0, path.length - type.length)}.${crypto.randomUUID()}.part${type}`;
    try {
      await make(partial);
      await renameWithRetry(partial, path);
      return path;
    } catch (error) {
      await rmWithRetry(partial).catch(() => undefined);
      throw error;
    }
  }
}

/** One name for everything that decides what a file holds. */
export function keyOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
