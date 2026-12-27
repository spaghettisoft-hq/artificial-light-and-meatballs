import type * as z from "zod/mini";
import type { FileCache } from "../../../engines/cache.ts";
import type { AudioEngine } from "../../../engines/audio/engine.ts";
import type { Listener } from "../../../engines/voice/listener.ts";
import type { Speaker } from "../../../engines/voice/speaker.ts";
import type { Stacks } from "./crew/stacks.ts";
import type { Splicey } from "./splicey/splicey.ts";
import type { Files } from "./files.ts";
import type { Http } from "./http.ts";
import type { Library } from "./library.ts";
import type { DataOf } from "../../web/src/protocol/index.ts";
import type { Providers } from "./providers/index.ts";
import type { Writes } from "./writes.ts";

/** Something a person can read and act on. Any other error is a bug and only its log says more. */
export class JobError extends Error {
  override name = "JobError";
}

/** Nothing is wrong, but it can't be done before then. `message` says what it waits for. The job is handed out again. */
export class Later extends Error {
  override name = "Later";
  readonly until: Date;
  constructor(until: Date, message: string) {
    super(message);
    this.until = until;
  }
}

/** What stays warm between jobs. */
export type Tools = {
  /** For an endpoint that `library` and `files` don't cover. */
  http: Http;
  /** Reads entities. A job changes them through `writes`. */
  library: Library;
  files: Files;
  speaker: Speaker;
  listener: Listener;
  /** Music, sounds and moving lips. */
  audio: AudioEngine;
  /** Finished pieces of film, by everything that decides how they look. */
  sections: FileCache;
  /** Who can be paid to make something. */
  providers: Providers;
  /** The ones whose terms the director has said allow a commercial. */
  confirmedProviders: ReadonlySet<string>;
  /** Who listens while he goes through his scenes. */
  stacks: Stacks;
  splicey: Splicey;
  /** Percent of the subscription that may be gone before drawings wait for the next one. */
  drawUntil: number;
};

/** Everything a job may use. */
export type JobContext = Tools & {
  jobId: string;
  /** How many times a worker has started it, with this one. */
  attempt: number;
  projectId: string | null;
  /** The money behind a paid job, as it was when this worker got it. */
  paid?: DataOf<"job">["paid"];
  /** Changes entities, once each however often the job runs. */
  writes: Writes;
  /** Proves to the API that this job is still ours. */
  lease: string;
  /** Throws, and ends the job, when it is no longer ours. `writes` and `files` ask before every try. */
  confirm: () => Promise<void>;
  /** Ends the job when it is cancelled, its lease is lost or the worker has to stop. */
  signal: AbortSignal;
  /** An empty folder that goes away with the job. */
  folder: string;
  /** Tells whoever is waiting. `fraction` runs from 0 to 1. Leave it out when nobody knows. */
  progress: (fraction: number | undefined, message?: string) => void;
  /** From here on the job reports its own end. Only for a type with `endsItself`. */
  handOver: () => void;
};

type Shape = z.ZodMiniType<Record<string, unknown>>;

export type JobType<Input extends Shape = Shape, Result extends Shape = Shape> = {
  type: string;
  /** How many may run at once here. */
  slots: number;
  /** Fewer than `slots`, when he set it so. Asked before each claim, so a change counts from the next job on. */
  atOnce?: (http: Http, signal: AbortSignal) => Promise<number>;
  input: Input;
  result: Result;
  run: (ctx: JobContext, input: z.infer<Input>) => Promise<z.infer<Result>>;
  /**
   * For a job that ends at an endpoint of its own, such as a paid one. It calls `ctx.handOver()` right
   * before the step that can't be taken back. After that the worker only keeps the lease, because a
   * failure here says nothing about whether money was spent. `failed` reports a failure from before
   * it, such as bad input. `error` is the sentence for it, and `cause` is what was thrown.
   */
  endsItself?: { failed: (job: Pick<JobContext, "http" | "jobId" | "lease">, error: string, cause: unknown) => Promise<void> };
  /** Runs once when the worker starts, for a tool that is slow the first time. After `stopping` aborts, nobody closes what it opens. */
  warm?: (tools: Tools, stopping: AbortSignal) => Promise<void>;
};

/** Ties a job's input and result to its schemas. A new job type is one file that exports this. */
export function defineJob<Input extends Shape, Result extends Shape>(job: JobType<Input, Result>): JobType {
  return {
    ...job,
    // The runner parses input with this job's own schema before it gets here.
    run: (ctx, input) => job.run(ctx, input as z.infer<Input>),
  };
}
