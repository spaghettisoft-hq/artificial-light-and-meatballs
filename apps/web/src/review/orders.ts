import * as z from "zod/mini";
import { newId } from "../protocol";
import { RequestError, type Store } from "../store";

const order = z.object({
  id: z.string(),
  projectId: z.string(),
  noteIds: z.array(z.string()),
  /** The studio has said yes, and the job is on its way back. */
  started: z.optional(z.boolean()),
});
/** Notes he sent, on their way to the crew. */
export type Order = z.infer<typeof order>;

const KEY = "alm.orders";
const RETRY_MS = 5000;
/** The states from which the crew can pick a note up. */
const OPEN = new Set(["queued", "sent", "working", "failed"]);

const listeners = new Set<() => void>();
let orders: readonly Order[] = read();
let wake: () => void = () => undefined;

function read(): readonly Order[] {
  try {
    const saved = z.array(order).safeParse(JSON.parse(localStorage.getItem(KEY) ?? "[]"));
    return saved.success ? saved.data : [];
  } catch {
    return [];
  }
}

/** Another window may have changed the list, so this starts from what is stored. */
function write(change: (now: readonly Order[]) => readonly Order[]): void {
  const stored = read();
  orders = change(stored.length > 0 ? stored : orders);
  try {
    localStorage.setItem(KEY, JSON.stringify(orders));
  } catch {
    // Without storage they still go out while this window is open.
  }
  for (const notify of [...listeners]) notify();
}

const drop = (id: string) => write((now) => now.filter((each) => each.id !== id));

export const currentOrders = (): readonly Order[] => orders;
export function watchOrders(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Asks the crew to do these notes. It is written down first, so a lost connection or a crash can't drop it. */
export function placeOrder(projectId: string, noteIds: string[]): void {
  write((now) => [...now, { id: newId(), projectId, noteIds }]);
  wake();
}

/**
 * Turns orders into jobs. A job can only start once the studio has the notes as he sent them, so an
 * order waits for that. Sending one twice is harmless, because the job has the order's id.
 */
export function runOrders(store: Store): () => void {
  /** Asked for, or waiting to be asked for again. */
  const asking = new Set<string>();
  const retries = new Set<ReturnType<typeof setTimeout>>();
  let queued = false;

  // A window that closed right after asking never saw the job. Asking again returns the same one.
  write((now) => now.map(({ id, projectId, noteIds }) => ({ id, projectId, noteIds })));

  const check = () => {
    queued = false;
    for (const each of orders) {
      if (asking.has(each.id)) continue;
      if (store.get("job", each.id)) drop(each.id);
      else void consider(each);
    }
  };
  const consider = async ({ id, projectId, noteIds, started }: Order) => {
    const live = noteIds.filter((each) => OPEN.has(store.get("note", each)?.data.state ?? ""));
    if (live.length === 0) {
      // He took it back, or it is over. Before the first sync there is nothing to go by.
      if (store.hasProject(projectId)) drop(id);
      return;
    }
    if (started) return;
    const isStored = (each: string) => {
      const copy = store.replica.serverCopy(each);
      return copy?.kind === "note" && OPEN.has(copy.data.state);
    };
    if (!live.every(isStored)) return;
    asking.add(id);
    const settle = () => {
      asking.delete(id);
      // The job may have come in before the answer did.
      soon();
    };
    try {
      await store.startJob({ id, type: "notes", projectId, input: { noteIds } });
      write((now) => now.map((each) => (each.id === id ? { ...each, started: true } : each)));
      settle();
    } catch (error) {
      if (error instanceof RequestError && error.status >= 400 && error.status < 500) {
        drop(id);
        store.say(error.message);
        settle();
        return;
      }
      const timer = setTimeout(() => {
        retries.delete(timer);
        settle();
      }, RETRY_MS);
      retries.add(timer);
    }
  };

  // The store speaks up on every keystroke. Once a turn is enough.
  const soon = () => {
    if (queued || orders.length === 0) return;
    queued = true;
    queueMicrotask(check);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY) return;
    orders = read();
    for (const notify of [...listeners]) notify();
  };
  wake = soon;
  window.addEventListener("storage", onStorage);
  const stop = store.subscribe(soon);
  soon();
  return () => {
    stop();
    for (const timer of retries) clearTimeout(timer);
    window.removeEventListener("storage", onStorage);
    wake = () => undefined;
  };
}
