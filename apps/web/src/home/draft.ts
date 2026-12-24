import * as z from "zod/mini";
import type { Choice } from "../products/for-idea";
import { hasLocks } from "../store/journal";
import { keepLocal, keysLocal, readLocal } from "../store/local";
import { same } from "../store/same";

/*
 * The idea he is in the middle of. Each window keeps its own under its own name, so none can write over
 * another's. A window that opens, or that he comes back to, goes on with what he wrote elsewhere, if it has
 * nothing of its own that would go away. Otherwise it only says that there is more.
 */

const KEY = "alm.ideas.";
/** Where there was one for all windows. */
const OLD_KEY = "alm.idea";
/** What this window was called before a reload. */
const LAST_KEY = "alm.window";
/** How many windows one remembers. */
const MOST_SEEN = 40;

/** What is in the idea box, on this device. Files do not fit here and must be attached again. */
export type SavedDraft = {
  text: string;
  /** What he said it is for. */
  goes?: Choice | undefined;
  /** The product it was for when he took it back, null for none. */
  was?: string | null | undefined;
};

const kept = z.object({
  text: z.string(),
  was: z.optional(z.nullable(z.string())),
  goes: z.optional(z.nullable(z.object({ id: z.string(), campaignId: z.optional(z.nullable(z.string())) }))),
  /** How many changes of each window are in this one. It says which of two is newer, and a clock can't. */
  seen: z._default(z.record(z.string(), z.number()), {}),
  /** Only for which to show first. */
  time: z._default(z.number(), 0),
  /** Words he said are still on their way. No other window may send it like that. */
  isOpen: z._default(z.boolean(), false),
});
type Kept = z.infer<typeof kept>;
/** `page` is the window whose it is. */
type Found = Kept & { page: string };

const NOTHING: Kept = { text: "", seen: {}, time: 0, isOpen: false };
/** A new one each time a page opens, because a tab that is duplicated has all of the first one's session. */
let page: string = crypto.randomUUID();
/** What this window has, and under whose name it is kept. Until he changes something that can be another's. */
let own: Kept = NOTHING;
let keptBy = page;
/** Windows that are open now. */
let alive: ReadonlySet<string> = new Set();

function read(key: string): Kept | undefined {
  try {
    return kept.safeParse(JSON.parse(readLocal(key) ?? "null")).data;
  } catch {
    return undefined;
  }
}

/** Whether all that is in `other` was known when `one` was written. */
const knows = (one: Kept, other: Kept): boolean => Object.entries(other.seen).every(([each, changes]) => (one.seen[each] ?? 0) >= changes);
const bothSeen = (one: Kept, other: Kept): Kept["seen"] =>
  Object.fromEntries([...Object.keys(one.seen), ...Object.keys(other.seen)].map((each) => [each, Math.max(one.seen[each] ?? 0, other.seen[each] ?? 0)]));
const isBlank = ({ text }: SavedDraft): boolean => text.trim() === "";

function all(): Found[] {
  return keysLocal(KEY).flatMap((key) => {
    const found = read(key);
    return found ? [{ ...found, page: key.slice(KEY.length) }] : [];
  });
}

/** What other windows have that this one doesn't, and that nobody went on with. The newest first. */
function others(): Found[] {
  const found = all();
  return found
    .filter((each) => each.page !== page && !knows(own, each) && !(each.isOpen && alive.has(each.page)))
    .filter((each) => !found.some((other) => other !== each && knows(other, each)))
    .sort((a, b) => b.time - a.time);
}

function take(found: Found): SavedDraft {
  own = { ...found, seen: bothSeen(own, found), isOpen: false };
  keptBy = found.page;
  return own;
}

const lockOf = (name: string): string => `alm.window:${name}`;
async function look(): Promise<void> {
  if (!hasLocks()) return;
  const { held = [] } = await navigator.locks.query();
  alive = new Set(held.flatMap(({ name = "" }) => (name.startsWith(lockOf("")) ? [name.slice(lockOf("").length)] : [])));
}

/** Call once, before the first box and after `restoreLocal`. */
export async function openDrafts(): Promise<void> {
  // The browser lets go when the window is gone, however it went.
  if (hasLocks()) void navigator.locks.request(lockOf(page), () => new Promise(() => undefined));
  await look().catch(() => undefined);
  // What nobody can come back to: another window went on with it, or it was sent.
  const found = all();
  const isOver = (each: Found) => !alive.has(each.page) && found.some((other) => other !== each && knows(other, each));
  const left = found.filter((each) => !isOver(each));
  const isSent = (each: Found) => isBlank(each) && !alive.has(each.page) && !left.some((other) => other !== each && knows(each, other));
  for (const each of found) if (isOver(each) || isSent(each)) keepLocal(KEY + each.page, null);
}

export function savedDraft(): SavedDraft {
  // Nothing keeps it any more, so it counts for nothing here either.
  if (own !== NOTHING && readLocal(KEY + keptBy) === null) own = NOTHING;
  if (own === NOTHING) open();
  return isBlank(own) ? { text: "" } : { text: own.text, goes: own.goes, was: own.was };
}

/** This window's own from before a reload, or else the newest. */
function open(): void {
  const old = read(OLD_KEY);
  if (old) {
    const name = crypto.randomUUID();
    if (!isBlank(old)) keepLocal(KEY + name, JSON.stringify({ ...old, seen: { [name]: 1 }, time: Date.now() } satisfies Kept));
    keepLocal(OLD_KEY, null);
  }
  const found = others().filter((each) => !isBlank(each));
  const first = found.find((each) => each.page === lastPage()) ?? found[0];
  if (first) take(first);
}

/** False when this device won't keep it. The draft still lives in the box until the page closes. */
export function keepDraft({ text, goes, was, isOpen = false }: SavedDraft & { isOpen?: boolean }): boolean {
  const next = { text, goes, was };
  if (!same(next, { text: own.text, goes: own.goes, was: own.was })) {
    const { [page]: changes = 0, ...seen } = own.seen;
    own = { ...next, isOpen, seen: { ...Object.fromEntries(Object.entries(seen).slice(-MOST_SEEN)), [page]: changes + 1 }, time: Date.now() };
    keptBy = page;
    rememberPage();
  }
  // It has nothing to say that isn't here already.
  if (own === NOTHING || keptBy !== page) return true;
  own = { ...own, isOpen };
  return keepLocal(KEY + page, JSON.stringify(own));
}

/**
 * Call it when he comes to this window. `goesOn` is what he went on with elsewhere, or sent from there, or
 * anything at all when there is nothing here. `more` is what is only in another window.
 */
export async function lookForMore(canTake: () => "all" | "same" | "nothing"): Promise<{ goesOn?: SavedDraft; more?: SavedDraft }> {
  await look().catch(() => undefined);
  const can = canTake();
  const found = others();
  const next = can === "nothing" ? undefined : (found.find((each) => own !== NOTHING && knows(each, own)) ?? (can === "all" ? found.find((each) => !isBlank(each)) : undefined));
  const goesOn = next && take(next);
  const more = others().find((each) => !isBlank(each));
  return { ...(goesOn && { goesOn }), ...(more && { more }) };
}

/** Puts the words of the other window behind these. */
export function addMore({ text, goes, was }: SavedDraft): SavedDraft | undefined {
  const more = others().find((each) => !isBlank(each));
  if (!more) return undefined;
  const isFirst = text.trim() === "";
  const all = { text: isFirst ? more.text : `${text.trimEnd()}\n${more.text}`, goes: isFirst ? more.goes : goes, was: isFirst ? more.was : was };
  own = { ...own, seen: bothSeen(own, more) };
  keepDraft(all);
  return all;
}

function lastPage(): string | null {
  try {
    return sessionStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}
function rememberPage(): void {
  try {
    sessionStorage.setItem(LAST_KEY, page);
  } catch {
    // Then a reload opens the newest.
  }
}
