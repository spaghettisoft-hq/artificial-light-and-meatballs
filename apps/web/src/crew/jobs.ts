import * as z from "zod/mini";
import { type EntityOf, type JobInputs, type JobType, newId } from "../protocol";
import { RequestError, type Store, useSelect } from "../store";
import { keepLocal, keysLocal, localSaved, readLocal } from "../store/local";

/** Work he asked for that the studio hasn't heard about yet. */
const request = z.object({ id: z.string(), type: z.string(), projectId: z.nullable(z.string()), input: z.record(z.string(), z.unknown()) });
type Request = z.infer<typeof request>;

/** One piece of work, from the moment he asks. `waiting` means it is still on this device. */
export type Work = Pick<EntityOf<"job">["data"], "type" | "input" | "progress" | "result" | "error"> & {
  id: string;
  status: EntityOf<"job">["data"]["status"] | "waiting";
};

/**
 * Each request is kept under its own key, so two open tabs never write over each other's. The field it was
 * written in forgets it in the same step and with `keepLocal` too, and it goes out once both are on the disk.
 * So a browser that is killed has it in the field or on its way, and never in both or neither.
 */
const KEY = "alm.asked.";
const RETRY_MS = 3_000;

/**
 * Asks the studio to do something. It waits for his own edits to land first, so the work starts
 * from what he sees. Asked offline, it is sent when the studio is back, even after a reload.
 */
class Outbox {
  private readonly store: Store;
  private asked: Request[];
  /** Not on the disk yet. */
  private readonly unsaved = new Set<string>();
  private isSending = false;
  /** Done once the answer to the request under way is here, or once it never will be. */
  private sending: Promise<void> = Promise.resolve();
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(store: Store) {
    this.store = store;
    this.asked = saved();
    store.subscribe(() => void this.send());
    // A picture that lands or is called off can be the last thing it waited for.
    store.uploads.subscribe(() => void this.send());
  }

  get waiting(): readonly Request[] {
    return this.asked;
  }

  add(asked: Request): void {
    this.asked = [...this.asked, asked];
    // If this device won't keep it, it is still sent as long as this page stays open.
    keepLocal(KEY + asked.id, JSON.stringify(asked));
    this.unsaved.add(asked.id);
    void localSaved().then(() => {
      this.unsaved.delete(asked.id);
      return this.send();
    });
    this.store.replica.poke();
  }

  private async send(): Promise<void> {
    const next = this.asked[0];
    if (!next || this.unsaved.has(next.id) || this.isSending || this.retry || this.store.status !== "live" || !isReady(this.store, next)) return;
    this.isSending = true;
    this.sending = this.ask(next);
    await this.sending;
    this.isSending = false;
    if (this.asked.length > 0) void this.send();
  }

  private async ask(next: Request): Promise<void> {
    try {
      // An id can be sent twice, so an answer that got lost does no harm. The type and input were checked where he asked.
      await this.store.startJob(next as Parameters<Store["startJob"]>[0]);
      this.forget(next.id);
    } catch (error) {
      // Called off while it was under way, so its answer is no news.
      if (!this.asked.includes(next)) return;
      if (error instanceof RequestError && error.status >= 400 && error.status < 500) {
        this.forget(next.id);
        this.store.say(error.message);
      } else {
        this.retry = setTimeout(() => {
          this.retry = undefined;
          void this.send();
        }, RETRY_MS);
      }
    }
  }

  /**
   * What nobody has heard about yet is as if he never asked. One that is under way may still get there, so
   * whoever stops the rest does it after that.
   */
  async callOff(run: string): Promise<void> {
    for (const { id, input } of this.asked) if (input.run === run) this.forget(id);
    await this.sending;
  }

  private forget(id: string): void {
    this.asked = this.asked.filter((one) => one.id !== id);
    // After a crash it may be sent again, which does no harm.
    keepLocal(KEY + id, null);
    this.store.replica.poke();
  }
}

const drawing = z.object({ recipe: z.object({ params: z.object({ shows: z.array(z.unknown()), onScreen: z.optional(z.array(z.string())) }) }) });
const shown = z.object({ id: z.string() });
/** Who a job is about, or who is in its picture, also as a face on a screen. */
function peopleIn(input: Request["input"]): string[] {
  const { shows = [], onScreen = [] } = drawing.safeParse(input).data?.recipe.params ?? {};
  return [...(typeof input.characterId === "string" ? [input.characterId] : []), ...shows.flatMap((one) => shown.safeParse(one).data?.id ?? []), ...onScreen];
}

const onScreen = z.object({ context: z.object({ map: z.object({ projectId: z.string() }) }) });

/** His edits have landed, and so have the pictures he attached. A long clip is not worth the wait. */
function isReady(store: Store, { projectId: owner, input }: Request): boolean {
  // What he says to Splicey belongs to no film, and is about the one on his screen.
  const projectId = owner ?? onScreen.safeParse(input).data?.context.map.projectId ?? null;
  // Somebody in the cast is in no project, and the studio has to know what he decided about them, also before it draws them.
  return !peopleIn(input).some((id) => store.isSending(id)) && (projectId === null || !store.isSending(projectId)) && !store.uploads.waitingFor(projectId).some(({ mime }) => mime.startsWith("image/"));
}

/** What earlier pages asked for and never sent. Another open tab may send it too, which is harmless. */
function saved(): Request[] {
  // Ids sort by when they were made.
  return keysLocal(KEY).sort().flatMap((key) => {
    try {
      return request.safeParse(JSON.parse(readLocal(key) ?? "null")).data ?? [];
    } catch {
      return [];
    }
  });
}

const outboxes = new WeakMap<Store, Outbox>();

function outboxOf(store: Store): Outbox {
  const known = outboxes.get(store) ?? new Outbox(store);
  outboxes.set(store, known);
  return known;
}

/** Sends what was asked before the page closed. Call once. */
export function resumeWork(store: Store): void {
  outboxOf(store);
}

/** Give it an `id` that is the same every time for something that should only happen once. */
export function startWork<T extends JobType>(store: Store, type: T, projectId: string | null, input: JobInputs[T], id = newId()): string {
  outboxOf(store).add({ id, type, projectId, input });
  return id;
}

/** Everything of one type in a project, oldest first, from the moment he asked. */
export function workOf(store: Store, type: JobType, projectId: string | null): Work[] {
  const known = store.list("job", projectId).filter(({ data }) => data.type === type);
  const ids = new Set(known.map(({ id }) => id));
  const waiting = outboxOf(store).waiting.filter((one) => one.type === type && one.projectId === projectId && !ids.has(one.id));
  return [
    // Ids sort by when they were made.
    ...known.sort((a, b) => (a.id < b.id ? -1 : 1)).map(({ id, data }) => ({ id, ...data })),
    ...waiting.map(({ id, input }): Work => ({ id, type, input, status: "waiting" })),
  ];
}

/** Every step of a run that is still on this device. */
export const askedInRuns = (store: Store, projectId: string): Work[] =>
  outboxOf(store).waiting.flatMap((one) => (one.projectId === projectId && typeof one.input.run === "string" ? [{ ...(one as Pick<Work, "id" | "type" | "input">), status: "waiting" as const }] : []));

/** Ends a run where it is. What it made so far stays. `isQuiet` is for a film that goes away with it, where he needs no word about it. */
export async function stopRun(store: Store, run: string, isQuiet = false): Promise<void> {
  await outboxOf(store).callOff(run);
  try {
    await store.stopRun(run);
  } catch (error) {
    // The studio never heard of it, so there is nothing that goes on.
    if (isQuiet || !store.list("job").some(({ data }) => data.input.run === run)) return;
    store.say(error instanceof RequestError && error.status < 500 && error.status > 0 ? error.message : "It couldn’t be stopped, because the studio doesn’t answer.");
  }
}

type Going = Work & { status: "waiting" | "queued" | "running" };

export const isGoing = (work: Work | undefined): work is Going => work !== undefined && ["waiting", "queued", "running"].includes(work.status);

/** The same list until something in it changes. */
export function useWork(type: JobType, projectId: string | null): Work[] {
  const text = useSelect((store) => JSON.stringify(workOf(store, type, projectId)));
  return parse(text);
}

const parsed = new Map<string, Work[]>();

function parse(text: string): Work[] {
  const known = parsed.get(text);
  if (known) return known;
  if (parsed.size > 40) parsed.clear();
  // The text was made by workOf, just above.
  const work = JSON.parse(text) as Work[];
  parsed.set(text, work);
  return work;
}
