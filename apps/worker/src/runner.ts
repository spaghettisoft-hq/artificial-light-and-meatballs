import { mkdir, mkdtemp, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { rmWithRetry } from "../../../engines/process.ts";
import { type EntityOf, parseEntity } from "../../web/src/protocol/index.ts";
import type { Config } from "./config.ts";
import { Away, backoff, type Call, type Http, Refused } from "./http.ts";
import { type JobContext, JobError, type JobType, Later, type Tools } from "./job.ts";
import { detail, log } from "./log.ts";
import { type Local, stayingHere } from "./providers/local.ts";
import { Writes } from "./writes.ts";

/** The API holds a claim open for 25 seconds. */
const CLAIM_TIMEOUT_MS = 40_000;
/** A lease lasts 60 seconds. Asking more often also means a cancelled job stops sooner. */
const RENEW_MS = 5_000;
/** How soon a slot that has nothing to do notices that he wants more at once. */
const LOOK_AGAIN_MS = 5_000;
/** Each progress report is a change that every open page receives. */
const PROGRESS_MS = 1_500;
/** A finished job is worth waiting out a long restart for. */
const FINISH_PATIENCE_MS = 900_000;

const claimed = z.object({ lease: z.string(), job: z.unknown(), local: z.optional(z.object({ provider: z.optional(z.string()) })) });
type Claim = { lease: string; job: EntityOf<"job">; local: Local | undefined };
type Held = { id: string; lease: string; lost: AbortController };
type Report = { status: "succeeded"; result: Record<string, unknown> } | { status: "failed"; error: string } | { status: "later"; error: string; until: string };
type Progress = { fraction?: number; message?: string };

/** Why a running job was stopped. Neither is the job's fault, so neither is reported. */
class Lost extends Error {}
class Stopping extends Error {}

/**
 * Claims and runs jobs. Every slot is a loop of its own that asks for one type, so a long render
 * never holds up a voice, and nothing needs a scheduler.
 */
export class Runner {
  private readonly http: Http;
  private readonly tools: Tools;
  private readonly config: Config;
  private readonly noMoreClaims = new AbortController();
  private readonly noMoreWork = new AbortController();
  private loops: Promise<void>[] = [];
  private isAway = false;
  /** How many slots of each type have a job, or wait for the next one. */
  private readonly busy = new Map<string, number>();

  constructor(http: Http, tools: Tools, config: Config) {
    this.http = http;
    this.tools = tools;
    this.config = config;
  }

  /** Starts nothing when `told` has aborted by the time it could. */
  async start(jobs: readonly JobType[], told?: AbortSignal): Promise<void> {
    await clearLeftovers(this.jobsFolder);
    if (told?.aborted) return;
    for (const job of jobs) {
      const slots = this.config.slots.get(job.type) ?? job.slots;
      if (slots === 0) continue;
      job.warm?.(this.tools, this.noMoreClaims.signal).catch((error: unknown) => log("could not warm up", { type: job.type, error: detail(error) }));
      for (let slot = 0; slot < slots; slot++) this.loops.push(this.loop(job));
      log("ready", { type: job.type, slots });
    }
  }

  /**
   * Takes no more jobs and lets the running ones finish. Past the limit they are dropped, and the
   * API queues them again when their leases run out.
   */
  async stop(): Promise<void> {
    this.noMoreClaims.abort(new Stopping());
    const limit = setTimeout(() => this.noMoreWork.abort(new Stopping()), this.config.drainMs);
    await Promise.all(this.loops);
    clearTimeout(limit);
    this.loops = [];
  }

  private busyWith({ type }: JobType): number {
    return this.busy.get(type) ?? 0;
  }

  private get jobsFolder(): string {
    return join(this.config.workDir, "jobs");
  }

  private async loop(job: JobType): Promise<void> {
    const { signal } = this.noMoreClaims;
    for (let failures = 0; !signal.aborted; ) {
      try {
        const most = (await job.atOnce?.(this.http, signal)) ?? Number.POSITIVE_INFINITY;
        // The others take what there is. When he wants fewer, nobody starts another one before enough of them are done.
        if (this.busyWith(job) >= most) {
          await sleep(LOOK_AGAIN_MS, undefined, { signal });
          continue;
        }
        this.busy.set(job.type, this.busyWith(job) + 1);
        try {
          const claim = await this.claim(job.type, signal);
          failures = 0;
          if (this.isAway) log("ALM is back");
          this.isAway = false;
          if (claim) await this.run(job, claim);
        } finally {
          this.busy.set(job.type, this.busyWith(job) - 1);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (!this.isAway || !(error instanceof Away)) log("could not claim a job", { type: job.type, error: detail(error) });
        this.isAway = error instanceof Away;
        await sleep(backoff(failures++), undefined, { signal }).catch(() => undefined);
      }
    }
  }

  private async claim(type: string, signal: AbortSignal): Promise<Claim | undefined> {
    const json = { worker: this.config.name, types: [type] };
    const call = { method: "POST" as const, json, signal, timeoutMs: CLAIM_TIMEOUT_MS, patienceMs: 0 };
    const answer = await this.http.read("/api/worker/claim", call, async (response): Promise<unknown> =>
      response.status === 204 ? undefined : response.json(),
    );
    if (answer === undefined) return undefined;
    const { lease, job: raw, local } = claimed.parse(answer);
    const job = parseEntity(raw);
    if (job?.kind !== "job") throw new Error("The API handed out something that isn't a job.");
    return { lease, job, local };
  }

  /** Runs one job from claim to report. It never throws, so its slot always carries on. */
  private async run(type: JobType, { lease, job, local }: Claim): Promise<void> {
    const about = { job: job.id, type: type.type };
    const started = performance.now();
    const lost = new AbortController();
    const signal = AbortSignal.any([lost.signal, this.noMoreWork.signal]);
    const finished = new AbortController();
    const held = { id: job.id, lease, lost };
    const news: { latest?: Progress } = {};
    let renewing: Promise<void> | undefined;
    let folder: string | undefined;
    let report: Report | undefined;
    let handedOver = false;
    let cause: unknown;
    try {
      renewing = this.renew(held, news, finished.signal);
      log("started", { ...about, attempt: job.data.attempt });
      await mkdir(this.jobsFolder, { recursive: true });
      folder = await mkdtemp(join(this.jobsFolder, `${process.pid}-`));
      const input = type.input.safeParse(job.data.input);
      if (!input.success) throw new JobError(`This ${type.type} job is missing something: ${z.prettifyError(input.error)}`);
      const confirm = async (): Promise<void> => {
        signal.throwIfAborted();
        await this.sayRunning(held, undefined, { signal });
      };
      const context: JobContext = {
        ...this.tools, jobId: job.id, attempt: job.data.attempt, projectId: job.projectId, paid: job.data.paid, lease, signal, confirm, folder,
        writes: new Writes(this.tools.library, job.id, { signal, confirm }),
        progress: (fraction, message) => {
          const known = fraction !== undefined && { fraction: Math.min(1, Math.max(0, fraction)) };
          news.latest = { ...known, ...(message && { message }) };
        },
        handOver: () => (handedOver = true),
      };
      // Whatever it starts stays under the same rule.
      const result = await stayingHere(local, () => type.run(context, input.data));
      signal.throwIfAborted();
      report = { status: "succeeded", result: type.result.parse(result) };
    } catch (error) {
      if (signal.aborted) {
        log("stopped", { ...about, why: signal.reason instanceof Lost ? "it was cancelled or its lease ended" : "the worker is stopping" });
      } else if (error instanceof Later && !type.endsItself) {
        log("waits", { ...about, until: error.until.toISOString(), why: error.message });
        report = { status: "later", error: error.message, until: error.until.toISOString() };
      } else {
        log("failed", { ...about, error: detail(error) });
        report = { status: "failed", error: plainMessage(error, type.type) };
        cause = error;
      }
    } finally {
      if (folder) await rmWithRetry(folder, { recursive: true }).catch(() => undefined);
    }
    try {
      if (report) await this.settle(type, held, { report, cause }, handedOver, { ...about, ms: Math.round(performance.now() - started) });
    } finally {
      // The lease is kept until the API knows the end. Otherwise it would hand out the job again.
      finished.abort();
      await renewing;
    }
  }

  /** Tells the API how a job ended, or lets the job's own endpoint do that. */
  private async settle(type: JobType, held: Held, { report, cause }: { report: Report; cause: unknown }, handedOver: boolean, about: Record<string, unknown>): Promise<void> {
    try {
      if (!type.endsItself) await this.finish(held, report);
      else if (report.status === "failed" && !handedOver) await type.endsItself.failed({ http: this.http, jobId: held.id, lease: held.lease }, report.error, cause);
      if (report.status === "succeeded") log("finished", about);
    } catch (error) {
      log("could not report a job", { ...about, error: detail(error) });
    }
  }

  private async finish({ id, lease }: Held, report: Report): Promise<void> {
    const call = { method: "POST" as const, json: { lease, ...report }, patienceMs: FINISH_PATIENCE_MS, signal: this.noMoreWork.signal };
    await this.http.send(`/api/worker/jobs/${id}`, call);
  }

  /** Renews the lease. Hearing that the job has moved on stops it. */
  private async sayRunning({ id, lease, lost }: Held, progress: Progress | undefined, call: Pick<Call, "signal" | "patienceMs">): Promise<void> {
    try {
      const json = { lease, status: "running", ...(progress && { progress }) };
      await this.http.send(`/api/worker/jobs/${id}`, { method: "POST", json, ...call });
    } catch (error) {
      if (error instanceof Refused) lost.abort(new Lost());
      throw error;
    }
  }

  /** Keeps the lease and passes progress on for as long as the job runs. */
  private async renew(held: Held, news: { latest?: Progress }, finished: AbortSignal): Promise<void> {
    let renewedAt = performance.now();
    let sent: Progress | undefined;
    while (!finished.aborted && !held.lost.signal.aborted) {
      await sleep(PROGRESS_MS, undefined, { signal: finished }).catch(() => undefined);
      if (finished.aborted) return;
      const progress = news.latest === sent ? undefined : news.latest;
      if (!progress && performance.now() - renewedAt < RENEW_MS) continue;
      try {
        await this.sayRunning(held, progress, { patienceMs: 0, signal: finished });
        renewedAt = performance.now();
        if (progress) sent = progress;
      } catch {
        // While the API is away the work goes on. It says whether the lease still counts when it is back.
      }
    }
  }
}

function plainMessage(error: unknown, type: string): string {
  if (error instanceof JobError || error instanceof Refused || error instanceof Away) return error.message;
  return `Something broke during this ${type} job. Try it again. The worker's log has the details.`;
}

/** Removes what a crash left behind. Folders start with the id of the process that made them. */
async function clearLeftovers(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    const pid = Number(name.split("-")[0]);
    if (isAlive(pid)) continue;
    await rmWithRetry(join(folder, name), { recursive: true }).catch((error: unknown) => log("could not clear a leftover", { name, error: detail(error) }));
  }
}

function isAlive(pid: number): boolean {
  try {
    return pid !== process.pid && process.kill(pid, 0);
  } catch {
    return false;
  }
}
