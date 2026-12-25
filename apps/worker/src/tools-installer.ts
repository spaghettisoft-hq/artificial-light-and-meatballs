import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { loadCatalog } from "../../../engines/tools/catalog.ts";
import { ToolsError, toolsFolder } from "../../../engines/tools/folder.ts";
import { install, type Progress } from "../../../engines/tools/install.ts";
import { backoff, type Http } from "./http.ts";
import { detail, log } from "./log.ts";

/** While something is being installed, so that Cancel counts at once. */
const BUSY_MS = 500;
const IDLE_MS = 2_000;
const TELL_MS = 250;

const tools = z.object({ wanted: z.array(z.string()) });

type Options = {
  http: Http;
  signal: AbortSignal;
  folder?: string;
  busyMs?: number;
  idleMs?: number;
  /** At most this often it says how far it is. */
  tellMs?: number;
};

type Running = { id: string; cancel: AbortController; done: Promise<void> };

/**
 * Installs what the director asked for in Settings, one after the other, and nothing else. It stops one as soon as
 * they don't want it any more. What came so far stays, and the next try carries on from there. It resolves once
 * `signal` aborts and nothing is being written any more, and it never rejects.
 */
export async function installWanted({ http, signal, folder = toolsFolder(), busyMs = BUSY_MS, idleMs = IDLE_MS, tellMs = TELL_MS }: Options): Promise<void> {
  let running: Running | undefined;
  let failures = 0;
  /** An answer that was asked for before an install ended may still have that one in it. */
  let ended = 0;
  let wake = new AbortController();

  const begin = (id: string): Running => {
    const cancel = new AbortController();
    const until = AbortSignal.any([signal, cancel.signal]);
    const done = installOne({ http, id, folder, signal, until, tellMs }).finally(() => {
      running = undefined;
      ended++;
      wake.abort();
    });
    return { id, cancel, done };
  };

  while (!signal.aborted) {
    const before = ended;
    wake = new AbortController();
    try {
      const { wanted } = await http.json(tools, "/api/tools", { signal, patienceMs: 0 });
      failures = 0;
      if (running && !wanted.includes(running.id)) running.cancel.abort();
      const [next] = wanted;
      if (!running && next !== undefined && ended === before) running = begin(next);
    } catch (error) {
      if (signal.aborted) break;
      // ALM is away, or from before it knew any tools. Whatever is being installed goes on.
      if (failures++ === 0) log("could not ask which tools to install", { error: detail(error) });
    }
    const pause = Math.max(running ? busyMs : idleMs, failures > 0 ? backoff(failures) : 0);
    await sleep(pause, undefined, { signal: AbortSignal.any([signal, wake.signal]) }).catch(() => undefined);
  }
  await running?.done;
}

type One = { http: Http; id: string; folder: string; signal: AbortSignal; until: AbortSignal; tellMs: number };

/** Installs one entry and says how that goes. `until` also ends when it is cancelled, `signal` only when the worker stops. */
async function installOne({ http, id, folder, signal, until, tellMs }: One): Promise<void> {
  type Step = { status: "downloading" | "installed" | "error" | "cancelled"; error?: string } & Partial<Omit<Progress, "id">>;
  const say = (step: Step, patienceMs?: number): Promise<unknown> =>
    http.send("/api/tools/progress", { method: "POST", json: { id, ...step }, signal, ...(patienceMs !== undefined && { patienceMs }) });

  let latest: Partial<Omit<Progress, "id">> | undefined;
  let telling: Promise<void> | undefined;
  const over = new AbortController();
  const tell = (progress: Partial<Omit<Progress, "id">>): void => {
    latest = progress;
    telling ??= tellLatest();
  };
  /** One at a time and in order, and the last one always, because a download may stand still after it. */
  const tellLatest = async (): Promise<void> => {
    while (latest) {
      const progress = latest;
      latest = undefined;
      // The next one says it better, so nobody tries this one again.
      await say({ status: "downloading", ...progress }, 0).catch(() => undefined);
      await sleep(tellMs, undefined, { signal: over.signal }).catch(() => undefined);
    }
    telling = undefined;
  };

  let end: Step;
  try {
    tell({});
    const { entries } = await loadCatalog({ folder });
    const entry = entries.find((one) => one.id === id);
    if (!entry) throw new ToolsError(`This computer has nothing called ${id} to install.`);
    log("installing", { tool: id, version: entry.version });
    await install(entry, { folder, signal: until, onProgress: ({ id: _, ...progress }) => tell(progress) });
    end = { status: "installed" };
  } catch (error) {
    if (until.aborted) end = { status: "cancelled" };
    else {
      log("could not install", { tool: id, error: detail(error) });
      end = { status: "error", error: error instanceof ToolsError ? error.message : `Something broke while ALM installed ${id}. Try it again.` };
    }
  }
  latest = undefined;
  over.abort();
  await telling;
  // The next worker goes on with it.
  if (signal.aborted) return;
  log("an install ended", { tool: id, status: end.status });
  await say(end).catch((error: unknown) => signal.aborted || log("could not say how an install ended", { tool: id, error: detail(error) }));
}
