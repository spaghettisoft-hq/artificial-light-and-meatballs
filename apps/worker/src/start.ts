import { join } from "node:path";
import { FileCache } from "../../../engines/cache.ts";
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
import { connect, type Providers } from "./providers/index.ts";
import { Runner } from "./runner.ts";
import { reportStandings } from "./standing-report.ts";

const TRIM_MS = 600_000;

export type Worker = { stop: () => Promise<void> };

export async function startWorker(config: Config, types: readonly JobType[] = jobs, providers: Providers = connect(config)): Promise<Worker> {
  const http = new Http(config.api, config.name);
  const downloads = new FileCache(join(config.workDir, "downloads"));
  const sections = new FileCache(join(config.workDir, "sections"));
  const speaker = new Speaker();
  const listener = new Listener();
  const stacks = new Stacks(config.workDir);
  const splicey = new Splicey(config.workDir);
  const tools = { http, library: new Library(http), files: new Files(http, downloads), speaker, listener, stacks, splicey, sections, providers, confirmedProviders: config.confirmedProviders, drawUntil: config.drawUntil };
  const runner = new Runner(http, tools, config);
  const trim = (): void => void Promise.all([downloads, sections].map((cache) => cache.trim(config.cacheBytes / 2)));
  trim();
  const trimming = setInterval(trim, TRIM_MS);
  await runner.start(types);
  const stopping = new AbortController();
  if (types.some(({ type }) => type === "derive")) {
    askForMissingCopies(http, tools.library, stopping.signal).catch((error: unknown) => {
      if (!stopping.signal.aborted) log("could not look for older files", { error: detail(error) });
    });
  }
  return {
    async stop() {
      stopping.abort();
      await runner.stop();
      clearInterval(trimming);
      await Promise.all([speaker.close(), listener.close(), stacks.closeAll(), splicey.close()]);
    },
  };
}

/** Runs until SIGTERM or Ctrl-C, then lets jobs finish. A second signal stops at once. */
export async function main(providers?: Providers): Promise<void> {
  capLog(process.env.ALM_CRASH_LOG);
  const config = readConfig(process.env);
  log("starting", { api: config.api, name: config.name, workDir: config.workDir });
  const worker = await startWorker(config, jobs, providers);
  const reporting = new AbortController();
  reportStandings({ http: new Http(config.api, config.name), workDir: config.workDir, drawUntil: config.drawUntil, signal: reporting.signal });
  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) process.exit(1);
    stopping = true;
    log("finishing what is running", { signal });
    reporting.abort();
    await worker.stop();
    log("stopped");
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void stop(signal));
}
