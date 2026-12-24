import { type DBSchema, type IDBPDatabase, openDB } from "idb";

/*
 * Small texts he is in the middle of, such as half an idea. They are read at once, so they are in
 * localStorage. A browser writes that to the disk seconds later, and one that is killed before has lost
 * them. So each is in IndexedDB as well, a few milliseconds later, and the next start puts back whatever
 * localStorage forgot. What is kept in one go, such as words and the note that they have landed, comes back
 * together or not at all.
 */

type Kept = {
  key: string;
  text: string | null;
  at: number;
  /** localStorage had no room for it. Otherwise a text that isn't there was taken away on purpose. */
  isOnlyHere?: boolean;
};
interface Schema extends DBSchema {
  texts: { key: string; value: Kept };
}

/** What the first version left in localStorage for a text it had no room for. */
const OLD_MARK = "\u0000";
/** Stands for a text that was taken away, until IndexedDB knows. */
const GONE = "\u0001";
const RETRY_MS = 1000;
/** How many times anything was kept. localStorage forgets this with the rest, and that is how it shows. */
const COUNT = "alm.kept";

let db: IDBPDatabase<Schema> | undefined;
/** Not in IndexedDB yet. */
let changed = new Map<string, Kept>();
/** What localStorage has no room for, or won't take. It is in IndexedDB, and read from here. */
const held = new Map<string, string | null>();
let last = 0;
let writing: Promise<void> | undefined;

export function readLocal(key: string): string | null {
  const text = held.get(key);
  if (text !== undefined) return text;
  const found = stored(key);
  return found === OLD_MARK || found === GONE ? null : found;
}

/** The names that begin with this and have a text. */
export function keysLocal(start: string): string[] {
  let there: string[] = [];
  try {
    there = Object.keys(localStorage);
  } catch {
    // Then there is only what this page holds.
  }
  return [...new Set([...there, ...held.keys()])].filter((key) => key.startsWith(start) && readLocal(key) !== null);
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Keeps a text on this device, or forgets it with `null`. False when nothing here will keep it. */
export function keepLocal(key: string, text: string | null): boolean {
  // A field saves what it opened with, too. On a slow disk that must not pass for something he wrote.
  if (!held.has(key) && readLocal(key) === text) return true;
  const isThere = text === null ? putGone(key) : put(key, text);
  last = Math.max(last, count()) + 1;
  put(COUNT, String(last));
  queueMicrotask(flush);
  changed.set(key, { key, text, at: last, isOnlyHere: !isThere });
  return isThere || db !== undefined;
}

function put(key: string, text: string | null): boolean {
  try {
    if (text === null) localStorage.removeItem(key);
    else localStorage.setItem(key, text);
    held.delete(key);
    return true;
  } catch {
    held.set(key, text);
    try {
      // An older one would look like the newest at the next start.
      localStorage.removeItem(key);
    } catch {
      // Nothing old is in here either.
    }
    return false;
  }
}

/** Without the mark, one that never had room here would look forgotten if the browser is killed now. */
function putGone(key: string): boolean {
  return (db !== undefined && put(key, GONE)) || put(key, null);
}

const count = (): number => Number(readLocal(COUNT)) || 0;

function flush(): void {
  // Still opening, or busy. It goes when that is done. One at a time, or an older text could land last.
  if (!db || writing || changed.size === 0) return;
  const going = changed;
  changed = new Map();
  writing = store(db, [...going.values()]).then(
    () => {
      writing = undefined;
      for (const [key, { text }] of going) if (text === null && stored(key) === GONE && !changed.has(key)) put(key, null);
      flush();
    },
    () => {
      writing = undefined;
      // It goes again, except for what he has written over since.
      for (const [key, each] of going) if (!changed.has(key)) changed.set(key, each);
      setTimeout(flush, RETRY_MS);
    },
  );
}

async function store(into: IDBPDatabase<Schema>, texts: readonly Kept[]): Promise<void> {
  const tx = into.transaction("texts", "readwrite");
  for (const each of texts) void tx.store.put(each).catch(() => undefined);
  await tx.done;
}

/** Resolves once everything kept so far is in both places. */
export async function localSaved(): Promise<void> {
  await Promise.resolve();
  while (writing) await writing;
}

/**
 * Call once, before anything reads. Puts back what localStorage lost when the browser was killed. The first
 * screen waits for it, as it does for everything else in IndexedDB. Shown sooner, a field would open without
 * his last words, and the next letter would write over them.
 */
export async function restoreLocal(database: string): Promise<void> {
  // Before anything can be written here.
  const known = count();
  try {
    const opened = await openDB<Schema>(`texts:${database}`, 1, { upgrade: (made) => void made.createObjectStore("texts", { keyPath: "key" }) });
    // All in one go, or another window could write one just before it is taken out here.
    const tx = opened.transaction("texts", "readwrite");
    const copies = await tx.store.getAll();
    for (const copy of copies) {
      const { key, text, at, isOnlyHere = false } = copy;
      const mark = stored(key);
      const isLost = at > known || (mark === null ? isOnlyHere : mark === OLD_MARK);
      // The browser was gone before this was taken away here too.
      if (!isLost && mark === GONE && !changed.has(key)) changed.set(key, { key, text: null, at: known });
      // localStorage has remembered that, and nobody needs to be told again.
      if (!isLost && mark === null && text === null) void tx.store.delete(key).catch(() => undefined);
      if (isLost && !changed.has(key) && !put(key, text)) changed.set(key, { ...copy, isOnlyHere: true });
    }
    await tx.done;
    last = Math.max(last, count(), ...copies.map(({ at }) => at));
    put(COUNT, String(last));
    db = opened;
    flush();
  } catch {
    // Without IndexedDB it is as good as localStorage alone.
  }
}
