import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { HOUSE } from "./agents/models.ts";
import { known, lookAtAll, lookAtLocal, modelHere, onNews } from "./agents/standing.ts";
import { type Http, Refused } from "./http.ts";
import { detail, log } from "./log.ts";
import { toVendor } from "./providers/legacy.ts";
import type { Probe } from "./providers/index.ts";
import { listProviders } from "./providers/registry.ts";

const LOOK_MS = 900_000;
/** Asking a program on this machine takes a few milliseconds, and the director may be waiting for it to show up. */
const LOOK_LOCALLY_MS = 30_000;
/** Three writers finish close together. */
const TOGETHER_MS = 1_000;

/** The one that a page from before `allowances` knows. */
const CHATGPT = "codex";

type Options = { http: Http; workDir: string; drawUntil: number; signal: AbortSignal; lookMs?: number; togetherMs?: number; signIns?: ReadonlyMap<string, Probe> };

/** Tells ALM which models work and what is left of each subscription, for Settings. It looks at the start and now and then. */
export function reportStandings({ http, workDir, drawUntil, signal, lookMs = LOOK_MS, togetherMs = TOGETHER_MS, signIns }: Options): void {
  let soon: NodeJS.Timeout | undefined;
  /** The last report replaces the one before, so there is none until each has been looked at. */
  let hasLooked = false;
  const send = async (): Promise<void> => {
    soon = undefined;
    const { standings, allowances: used } = known();
    const others = listProviders().flatMap(({ id, models, locality, auth }) => {
      // Somebody with a sign-in of its own writes nothing, and has no one model.
      const model = models?.writer ?? (locality === "loopback" ? (modelHere(id) ?? "") : auth.kind === "inAppLogin" ? "" : undefined);
      return model !== undefined && !HOUSE.some(({ provider }) => provider === id) ? [{ provider: id, model }] : [];
    });
    const models = [...HOUSE, ...others].flatMap(({ provider, model }) => {
      const standing = standings.get(provider);
      return standing ? [{ vendor: toVendor(provider), model, ...standing, says: standing.says.slice(0, 200) }] : [];
    });
    const allowances = Object.fromEntries([...used].map(([provider, allowance]) => [provider, { ...allowance, drawUntil }]));
    // The same once more by its old name.
    const chatgpt = allowances[CHATGPT] ?? null;
    await http.send("/api/worker/status", { method: "PUT", json: { models, chatgpt, allowances }, signal, patienceMs: 0 }).catch((error: unknown) => {
      // An ALM from before Settings has nowhere to put it.
      if (!(error instanceof Refused && error.status === 404)) throw error;
    });
  };
  const report = (): void => {
    if (!hasLooked || soon || signal.aborted) return;
    soon = setTimeout(() => void send().catch((error: unknown) => signal.aborted || log("could not say which models work", { error: detail(error) })), togetherMs);
  };
  const look = async (): Promise<void> => {
    await mkdir(workDir, { recursive: true });
    const folder = await mkdtemp(join(workDir, "look-"));
    try {
      await lookAtAll(folder, signal, signIns);
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    }
    hasLooked = true;
    report();
  };
  const lookNow = (): void => void look().catch((error: unknown) => signal.aborted || log("could not look at the models", { error: detail(error) }));
  onNews(report);
  lookNow();
  const looking = setInterval(lookNow, lookMs);
  const lookingHere = setInterval(() => void lookAtLocal(signal), LOOK_LOCALLY_MS);
  signal.addEventListener("abort", () => {
    clearInterval(looking);
    clearInterval(lookingHere);
    clearTimeout(soon);
  }, { once: true });
}
