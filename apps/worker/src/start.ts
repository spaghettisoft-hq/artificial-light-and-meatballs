import { join } from "node:path";
import { FileCache } from "../../../engines/cache.ts";
import { AudioEngine } from "../../../engines/audio/engine.ts";
import { clearScratch } from "../../../engines/audio/scratch.ts";
import { Listener } from "../../../engines/voice/listener.ts";
import { Speaker } from "../../../engines/voice/speaker.ts";
import { askForMissingCopies } from "./backfill.ts";
import { type Config, readConfig } from "./config.ts";
import { Stacks } from "./crew/stacks.ts";
import { Splicey } from "./splicey/splicey.ts";
import { Files } from "./files.ts";
import { Http } from "./http.ts";
import type { JobType } from "./job.ts";
import { jobs } from "./jobs/index.ts";
import { Library } from "./library.ts";
import { capLog, detail, log } from "./log.ts";
import { connect, type Providers, signIns } from "./providers/index.ts";
import { meterAt, useMeter } from "./providers/meter.ts";
import { Runner } from "./runner.ts";
import { sessionIn } from "./session.ts";
import { reportStandings } from "./standing-report.ts";
import { installWanted } from "./tools-installer.ts";

const TRIM_MS = 600_000;

export type Worker = { stop: () => Promise<void> };

/** Once `told` aborts it takes no job, also when that happens before it is up. Whoever started it still has to stop it. */
export async function startWorker(config: Config, types: readonly JobType[] = jobs, providers: Providers = connect(config), told?: AbortSignal): Promise<Worker> {
  const http = new Http(sessionIn(config.sessionFile), config.name);
  const uncounted = useMeter(meterAt(http));
  const downloads = new FileCache(join(config.workDir, "downloads"));
  const sections = new FileCache(join(config.workDir, "sections"));
  void clearScratch();
  const speaker = new Speaker();
  const listener = new Listener();
  const audio = new AudioEngine();
  const stacks = new Stacks(config.workDir);
  const splicey = new Splicey(config.workDir);
  const tools = { http, library: new Library(http), files: new Files(http, downloads), speaker, listener, audio, stacks, splicey, sections, providers, confirmedProviders: config.confirmedProviders, drawUntil: config.drawUntil };
  const runner = new Runner(http, tools, config);
  const trim = (): void => void Promise.all([downloads, sections].map((cache) => cache.trim(config.cacheBytes / 2)));
  trim();
  const trimming = setInterval(trim, TRIM_MS);
  await runner.start(types, told);
  const stopping = new AbortController();
  if (!told?.aborted && types.some(({ type }) => type === "derive")) {
    askForMissingCopies(http, tools.library, stopping.signal).catch((error: unknown) => {
      if (!stopping.signal.aborted) log("could not look for older files", { error: detail(error) });
    });
  }
  return {
    async stop() {
      stopping.abort();
      await runner.stop();
      clearInterval(trimming);
      await Promise.all([speaker.close(), listener.close(), audio.close(), stacks.closeAll(), splicey.close()]);
      uncounted();
    },
  };
}

/** Runs until SIGTERM, Ctrl-C or `told`, then lets jobs finish. A second signal stops at once. */
export async function main(providers?: Providers, told?: AbortSignal): Promise<void> {
  capLog(process.env.ALM_CRASH_LOG);
  const config = readConfig(process.env);
  log("starting", { session: config.sessionFile, name: config.name, workDir: config.workDir });
  const stopping = new AbortController();
  const stop = (signal: string): void => {
    if (stopping.signal.aborted) process.exit(1);
    log("finishing what is running", { signal });
    stopping.abort();
  };
  // Before anything starts, so that a stop counts from here on.
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => stop(signal));
  if (told?.aborted) stop("told");
  else told?.addEventListener("abort", () => stop("told"), { once: true });

  const { signal } = stopping;
  const worker = await startWorker(config, jobs, providers, signal);
  let installing: Promise<void> | undefined;
  if (!signal.aborted) {
    const http = new Http(sessionIn(config.sessionFile), config.name);
    reportStandings({ http, workDir: config.workDir, drawUntil: config.drawUntil, signal, signIns: signIns(config) });
    installing = installWanted({ http, signal });
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  }
  await Promise.all([worker.stop(), installing]);
  log("stopped");
  process.exit(0);
}
