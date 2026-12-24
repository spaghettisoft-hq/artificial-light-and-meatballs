import { availableParallelism, homedir, hostname } from "node:os";
import { resolve } from "node:path";
import * as z from "zod/mini";
import { appPaths } from "../../../engines/paths.ts";

export type Config = {
  /** `ALM_API`: where the API is, such as `http://127.0.0.1:4300`. */
  api: string;
  /** `ALM_WORKER_NAME`: how changes are signed. */
  name: string;
  /** `ALM_WORK_DIR`: the cache and files in progress. All of it can be deleted while stopped. */
  workDir: string;
  /** `ALM_CONCURRENCY`: slots by job type, such as `derive=2,render=1`. 0 turns a type off. */
  slots: ReadonlyMap<string, number>;
  /** `ALM_CACHE_GB`: how much of the disk finished sections and downloads may keep. */
  cacheBytes: number;
  /** `ALM_DRAIN_SECONDS`: how long running jobs get to finish after SIGTERM. */
  drainMs: number;
  /** `ALM_HIGGSFIELD`: the Higgsfield CLI, signed in as the director. */
  higgsfield: string;
  /** `ALM_CONFIRMED_PROVIDERS`: names with commas, such as `higgsfield`. The director said their terms allow a commercial. */
  confirmedProviders: ReadonlySet<string>;
  /** `ALM_DRAW_UNTIL`: how many percent of the ChatGPT subscription may be used up, by anybody, before drawings wait. */
  drawUntil: number;
};

const number = (fallback: number) =>
  z.pipe(z._default(z.string().check(z.regex(/^\d+(\.\d+)?$/)), String(fallback)), z.transform(Number));

const environment = z.object({
  ALM_API: z._default(z.url(), "http://127.0.0.1:4300"),
  ALM_WORKER_NAME: z._default(z.string().check(z.minLength(1)), hostname().split(".")[0] ?? "worker"),
  ALM_WORK_DIR: z.optional(z.string().check(z.minLength(1))),
  ALM_CONCURRENCY: z._default(z.string().check(z.regex(/^$|^[a-z]+=\d+(,[a-z]+=\d+)*$/)), ""),
  ALM_CACHE_GB: number(30),
  ALM_DRAIN_SECONDS: number(120),
  ALM_DRAW_UNTIL: number(80),
  ALM_CONFIRMED_PROVIDERS: z._default(z.string().check(z.regex(/^$|^[a-z]+(,[a-z]+)*$/)), ""),
  ALM_HIGGSFIELD: z._default(z.string().check(z.minLength(1)), "higgsfield"),
});

export function readConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const read = environment.safeParse(env);
  if (!read.success) {
    const { path, message } = read.error.issues[0] ?? { path: [], message: "" };
    throw new Error(`${path.join(".")} has a value the worker can't use: ${message}`);
  }
  const values = read.data;
  const slots = values.ALM_CONCURRENCY.split(",").filter(Boolean).map((part) => part.split("="));
  return {
    api: values.ALM_API.replace(/\/+$/, ""),
    name: values.ALM_WORKER_NAME,
    workDir: resolve(appPaths({ env, platform: process.platform, home: homedir() }).work),
    slots: new Map(slots.map(([type = "", count]) => [type, Number(count)])),
    cacheBytes: values.ALM_CACHE_GB * 1e9,
    drainMs: values.ALM_DRAIN_SECONDS * 1000,
    higgsfield: values.ALM_HIGGSFIELD,
    drawUntil: values.ALM_DRAW_UNTIL,
    confirmedProviders: new Set(values.ALM_CONFIRMED_PROVIDERS.split(",").filter(Boolean)),
  };
}

/** Light media jobs side by side, leaving most of the machine for a render. */
export const LIGHT_SLOTS = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 3)));
