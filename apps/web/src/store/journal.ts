import type { Pending } from "./changes";

/**
 * IndexedDB answers a few milliseconds after a keystroke, and a page can be gone by then. So each
 * edit goes into localStorage first, before the key event ends. It leaves when IndexedDB has it, and
 * the next start picks up whatever is left.
 */
const PREFIX = "alm.journal.";

const key = (database: string, owner: string) => `${PREFIX}${database}.${owner}`;

export function writeJournal(database: string, owner: string, entries: readonly object[]): boolean {
  try {
    if (entries.length > 0) localStorage.setItem(key(database, owner), JSON.stringify(entries));
    else localStorage.removeItem(key(database, owner));
    return true;
  } catch {
    // A full or blocked localStorage leaves the IndexedDB write as the only copy.
    return false;
  }
}

/** What tabs that are gone left behind, and whose it was. */
export function readJournals<E = Pending>(database: string, isAlive: (owner: string) => boolean): { owners: string[]; entries: E[] } {
  const owners: string[] = [];
  const entries: E[] = [];
  try {
    const start = key(database, "");
    for (const name of Object.keys(localStorage)) {
      const owner = name.slice(start.length);
      if (!name.startsWith(start) || isAlive(owner)) continue;
      owners.push(owner);
      // Only writeJournal writes this key.
      entries.push(...(JSON.parse(localStorage.getItem(name) ?? "[]") as E[]));
    }
  } catch {
    // What was read so far still counts.
  }
  return { owners, entries };
}

/** Whose journal a localStorage key is, or null for any other key. */
export function journalOwner(database: string, name: string | null): string | null {
  const start = key(database, "");
  return name?.startsWith(start) ? name.slice(start.length) : null;
}

/** Only for journals that were read and are in IndexedDB now. Another one may have words nobody has seen. */
export function clearJournals(database: string, owners: Iterable<string>): void {
  for (const owner of owners) writeJournal(database, owner, []);
}

export const hasLocks = () => typeof navigator !== "undefined" && navigator.locks !== undefined;

/** Runs when a tab is gone. Never runs where the browser cannot tell. */
export function whenGone(owner: string, signal: AbortSignal, work: () => void): void {
  if (!hasLocks()) return;
  navigator.locks.request(`alm:${owner}`, { signal }, () => undefined).then(work, () => undefined);
}

const LONGEST_TURN_MS = 1500;

/** One tab at a time takes over what a closed one left. A frozen tab must not keep the others out. */
export async function takingOver(work: () => Promise<void>): Promise<void> {
  if (!hasLocks()) return work();
  let ran = false;
  const signal = AbortSignal.timeout(LONGEST_TURN_MS);
  await navigator.locks
    .request("alm-taking-over", { signal }, () => {
      ran = true;
      return work();
    })
    .catch((error: unknown) => {
      if (ran) throw error;
      return work();
    });
}

/** Which tabs are still open. Each holds a lock for as long as it lives. */
export async function openOwners(): Promise<Set<string>> {
  if (typeof navigator === "undefined" || !navigator.locks) return new Set();
  const { held = [] } = await navigator.locks.query();
  return new Set(held.flatMap(({ name }) => (name?.startsWith("alm:") ? [name.slice(4)] : [])));
}

export function holdOwner(owner: string): () => void {
  if (typeof navigator === "undefined" || !navigator.locks) return () => undefined;
  let release: () => void = () => undefined;
  void navigator.locks.request(`alm:${owner}`, () => new Promise<void>((done) => (release = done)));
  return () => release();
}
