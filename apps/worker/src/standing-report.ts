import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { known, lookAtAll, onNews, VENDORS, WRITERS } from "./agents/standing.ts";
import { type Http, Refused } from "./http.ts";
import { detail, log } from "./log.ts";

const LOOK_MS = 900_000;
/** Three writers finish close together. */
const TOGETHER_MS = 1_000;

type Options = { http: Http; workDir: string; drawUntil: number; signal: AbortSignal; lookMs?: number; togetherMs?: number };

/** Tells ALM which models work and what is left of the ChatGPT week, for Settings. It looks at the start and now and then. */
export function reportStandings({ http, workDir, drawUntil, signal, lookMs = LOOK_MS, togetherMs = TOGETHER_MS }: Options): void {
  let soon: NodeJS.Timeout | undefined;
  /** The last report replaces the one before, so there is none until each has been looked at. */
  let hasLooked = false;
  const send = async (): Promise<void> => {
    soon = undefined;
    const { standings, allowance } = known();
    const models = VENDORS.flatMap((vendor) => {
      const standing = standings.get(vendor);
      return standing ? [{ vendor, model: WRITERS[vendor].model, ...standing, says: standing.says.slice(0, 200) }] : [];
    });
    const chatgpt = allowance ? { ...allowance, drawUntil } : null;
    await http.send("/api/worker/status", { method: "PUT", json: { models, chatgpt }, signal, patienceMs: 0 }).catch((error: unknown) => {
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
      await lookAtAll(folder, signal);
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
  signal.addEventListener("abort", () => {
    clearInterval(looking);
    clearTimeout(soon);
  }, { once: true });
}
