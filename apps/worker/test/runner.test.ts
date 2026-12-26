import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { Listener } from "../../../engines/voice/listener.ts";
import { chosenEar, chosenVoice } from "../../../engines/voice/model.ts";
import { Speaker } from "../../../engines/voice/speaker.ts";
import { readConfig } from "../src/config.ts";
import { backoff } from "../src/http.ts";
import { defineJob, type JobContext, JobError, type JobType, type Tools } from "../src/job.ts";
import { transcribe } from "../src/jobs/transcribe.ts";
import { voice } from "../src/jobs/voice.ts";
import { rotate } from "../src/log.ts";
import { sessionIn } from "../src/session.ts";
import { startWorker, type Worker } from "../src/start.ts";
import { fakeApi, hurryTheClock, realSleep, until } from "./fake-api.ts";
import "./quiet.ts";

const workDir = await mkdtemp(join(tmpdir(), "alm-worker-"));
const api = await fakeApi();
let worker: Worker | undefined;
afterEach(() => worker?.stop());
after(async () => {
  api.close();
  await rm(workDir, { recursive: true, force: true });
});

function jobType(type: string, slots: number, run: (ctx: JobContext, input: { n?: number | undefined }) => Promise<Record<string, unknown>>): JobType {
  return defineJob({ type, slots, input: z.object({ n: z.optional(z.number()) }), result: z.record(z.string(), z.unknown()), run });
}

async function start(types: JobType[], env: Record<string, string> = {}): Promise<Worker> {
  worker = await startWorker(readConfig({ ALM_SESSION_FILE: api.sessionFile, ALM_WORK_DIR: workDir, ALM_DRAIN_SECONDS: "1", ...env }), types);
  return worker;
}
const reportsOf = (id: string) => api.reports.filter((report) => report.id === id);
const ended = (id: string) => until(() => reportsOf(id).find(({ status }) => status !== "running"), "a job to end");

it("runs light jobs together and heavy ones one at a time", async () => {
  const running = { light: 0, heavy: 0 };
  const most = { light: 0, heavy: 0 };
  const track = (type: "light" | "heavy") => async () => {
    most[type] = Math.max(most[type], ++running[type]);
    // The light ones wait for each other, however busy the machine is. A heavy one would show a second beside it.
    if (type === "light") await until(() => most.light === 3, "three light jobs at once");
    else await sleep(80);
    running[type]--;
    return { type };
  };
  const ids = ["light", "heavy", "light", "heavy", "light", "heavy"].map((type) => api.add(type));
  await start([jobType("light", 3, track("light")), jobType("heavy", 1, track("heavy"))]);
  const results = await Promise.all(ids.map(ended));
  assert.deepEqual(results.map(({ result }) => result), ["light", "heavy", "light", "heavy", "light", "heavy"].map((type) => ({ type })));
  assert.deepEqual(most, { light: 3, heavy: 1 });
  assert(api.claims.every((types) => types.length === 1));
});

it("runs as many at once as he set, whatever they are for, and more from the moment he wants more", async () => {
  let wanted = 1;
  const running = new Set<number>();
  const most: number[] = [];
  const one = jobType("draw", 4, async (_, { n = 0 }) => {
    running.add(n);
    most.push(running.size);
    await sleep(120);
    running.delete(n);
    return {};
  });
  await start([{ ...one, atOnce: async () => wanted }]);
  const first = [1, 2, 3].map((n) => api.add("draw", { n }));
  await Promise.all(first.map(ended));
  assert.deepEqual(most, [1, 1, 1]);
  wanted = 3;
  // An idle slot looks again within a few seconds.
  await sleep(5_500);
  most.length = 0;
  await Promise.all([4, 5, 6, 7].map((n) => ended(api.add("draw", { n }))));
  assert.equal(Math.max(...most), 3);
});

it("starts no new one while more are running than he wants now, and stops though nobody says how many", async () => {
  let wanted = 3;
  let isStuck = false;
  const going = new Map<number, () => void>();
  const began: number[] = [];
  const one = jobType("draw", 4, async (_, { n = 0 }) => {
    began.push(n);
    await new Promise<void>((resolve) => going.set(n, resolve));
    return {};
  });
  const atOnce = async (_: unknown, signal: AbortSignal) => {
    if (isStuck) await new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    return wanted;
  };
  const running = await start([{ ...one, atOnce }]);
  for (const n of [1, 2, 3]) api.add("draw", { n });
  await until(() => began.length === 3, "three to begin");
  wanted = 1;
  const next = api.add("draw", { n: 4 });
  going.get(began[0]!)?.();
  await sleep(700);
  assert.equal(began.length, 3, "Two are still going, and he wants one.");
  going.get(began[1]!)?.();
  going.get(began[2]!)?.();
  await until(() => began.includes(4), "the next one to begin", 12_000);
  going.get(4)?.();
  await ended(next);
  isStuck = true;
  // Each slot has asked by then.
  await sleep(5_500);
  const from = performance.now();
  await running.stop();
  assert(performance.now() - from < 2_000, "It waits for nobody's answer.");
});

it("tells people what they can act on, and hides what they can't", async () => {
  await start([jobType("odd", 1, async (_ctx, { n }) => {
    if (n === 1) throw new JobError("That video has no frames in it.");
    throw new TypeError("undefined is not a function");
  })]);
  assert.equal((await ended(api.add("odd", { n: 1 }))).error, "That video has no frames in it.");
  assert.match((await ended(api.add("odd"))).error ?? "", /^Something broke during this odd job/);
  assert.match((await ended(api.add("odd", { n: "x" }))).error ?? "", /missing something/);
});

it("ends a paid job at its own endpoint, and says nothing once money may be spent", async () => {
  let isLost = false;
  const paid: JobType = {
    ...jobType("paid", 1, async ({ http, jobId, lease, handOver }, { n }) => {
      if (n === 1) throw new JobError("That recipe has no model.");
      handOver();
      if (n === 2) {
        isLost = true;
        throw new Error("The answer got lost.");
      }
      await http.send(`/api/worker/jobs/${jobId}/paid`, { method: "POST", json: { lease, step: "settled" } });
      return {};
    }),
    endsItself: {
      failed: async ({ http, jobId, lease }, error, cause) => {
        assert(cause instanceof JobError);
        await http.send(`/api/worker/jobs/${jobId}/paid`, { method: "POST", json: { lease, step: "unsent", error } });
      },
    },
  };
  await start([paid]);
  const steps = async (input: object): Promise<unknown> => {
    const before = api.reports.length;
    const id = api.add("paid", input);
    await until(() => isLost || api.reports.slice(before).some(({ step }) => step), "the job to end");
    // Long enough for a report that shouldn't come.
    await sleep(300);
    assert.deepEqual(reportsOf(id).filter(({ status }) => status !== "running"), []);
    return api.reports.slice(before).filter((report) => report.step).map(({ step, error }) => [step, error?.split(":")[0]]);
  };
  assert.deepEqual(await steps({}), [["settled", undefined]]);
  assert.deepEqual(await steps({ n: 1 }), [["unsent", "That recipe has no model."]]);
  assert.deepEqual(await steps({ n: "bad" }), [["unsent", "This paid job is missing something"]]);
  assert.deepEqual(await steps({ n: 2 }), []);
});

it("waits for the API and reports once it is back", async (t) => {
  hurryTheClock(t);
  await start([jobType("patient", 1, async () => {
    api.state.failNext = 3;
    return { ok: true };
  })]);
  api.state.failNext = 2;
  const id = api.add("patient");
  assert.equal((await ended(id)).status, "succeeded");
  assert(backoff(0, 1) === 250 && backoff(3, 1) === 2000 && backoff(50, 1) === 15_000);
});

it("keeps the lease while its last report can't get through", async (t) => {
  hurryTheClock(t);
  await start([jobType("stuck", 1, async () => ({ done: true }))]);
  api.state.refuseEndings = true;
  const id = api.add("stuck");
  try {
    const { reports } = await until(() => api.refused.find((one) => one.id === id), "an end that can't get through");
    // A lease is renewed every five seconds, so this is long enough to see one.
    await until(() => api.reports.slice(reports).some((report) => report.id === id && report.status === "running"), "a renewal after it");
  } finally {
    api.state.refuseEndings = false;
  }
  const claims = api.claims.length;
  assert.equal((await ended(id)).status, "succeeded");
  // A slot looks for its next job only once its renewals are over.
  await until(() => api.claims.length > claims, "the next claim");
  const settled = reportsOf(id).length;
  // Longer than a renewal and the look before it.
  await sleep(7_000);
  assert.equal(reportsOf(id).length, settled, "It stops once the end is known.");
});

it("sends progress, and stops a job that was cancelled", async (t) => {
  hurryTheClock(t);
  let why: unknown;
  let folder = "";
  await start([jobType("long", 1, async (ctx) => {
    folder = ctx.folder;
    ctx.progress(0.5, "Halfway");
    // It only ends when it is stopped, which may have happened already.
    await new Promise((resolve) => (ctx.signal.aborted ? resolve(undefined) : ctx.signal.addEventListener("abort", resolve, { once: true })));
    why = ctx.signal.reason;
    ctx.signal.throwIfAborted();
    return {};
  })]);
  const id = api.add("long");
  const news = await until(() => reportsOf(id).find(({ progress }) => progress), "progress");
  assert.deepEqual(news.progress, { fraction: 0.5, message: "Halfway" });
  api.cancelled.add(id);
  const sent = reportsOf(id).length;
  // The next renewal is up to five seconds away.
  await until(() => why, "the job to stop");
  await until(() => !existsSync(folder), "its folder to go");
  assert.equal(reportsOf(id).length, sent, "Nothing gets through once it is cancelled.");
});

it("lets jobs finish when it stops, and drops those that take too long", async () => {
  let finish: (() => void) | undefined;
  const quick = jobType("quick", 1, () => new Promise((resolve) => (finish = () => resolve({ done: true }))));
  const first = await start([quick]);
  const id = api.add("quick");
  const finishIt = await until(() => finish, "the job to begin");
  const stopping = first.stop();
  finishIt();
  await stopping;
  assert.equal((await ended(id)).status, "succeeded");
  const left = api.add("quick");
  await sleep(100);
  assert.equal(reportsOf(left).length, 0, "It takes nothing new.");

  let begun = false;
  let stopped = false;
  const second = await start([jobType("endless", 1, async ({ signal }) => {
    begun = true;
    await sleep(60_000, undefined, { signal }).catch(() => (stopped = true));
    signal.throwIfAborted();
    return {};
  })]);
  const endless = api.add("endless");
  await until(() => begun, "the job to begin");
  await second.stop();
  assert(stopped);
  assert.equal(reportsOf(endless).filter(({ status }) => status !== "running").length, 0);
});

it("goes on with its work when the server starts again with another secret", async (t) => {
  hurryTheClock(t);
  let runs = 0;
  let wasStopped = false;
  let begun = false;
  await start([jobType("steady", 1, async ({ signal, confirm, progress }) => {
    runs++;
    signal.addEventListener("abort", () => (wasStopped = true));
    begun = true;
    // More news than the worker may send, so it keeps asking. Its clock is the worker's, however fast that runs.
    let isWaiting = true;
    const news = (async () => {
      for (let count = 0; isWaiting; count++) {
        progress(undefined, String(count));
        await sleep(100);
      }
    })();
    try {
      await until(() => api.turnedAway() > 1, "the server to turn the worker away");
      // This is what a job does before each write. It waits, and doesn't give up.
      await confirm();
    } finally {
      isWaiting = false;
      await news;
    }
    return { runs };
  })]);
  const id = api.add("steady");
  await until(() => begun, "the job to begin");
  api.changeSecret();
  // The old file is still there for a moment, and then half of a new one.
  await until(() => api.turnedAway() > 3, "a few tries with the old secret");
  await writeFile(api.sessionFile, "{");
  await realSleep(300);
  assert.equal(reportsOf(id).filter(({ status }) => status !== "running").length, 0);
  api.tellSession();
  assert.equal((await ended(id)).status, "succeeded");
  assert.deepEqual([runs, wasStopped], [1, false]);
});

it("gives its secret to nobody but this machine", async () => {
  const path = join(workDir, "elsewhere.json");
  for (const origin of ["https://alm.example", "http://127.0.0.1.alm.example:80", "http://127.0.0.1:80@alm.example", "http://10.0.0.2:4300"]) {
    await writeFile(path, JSON.stringify({ origin, pid: 1, agent: "x" }));
    await assert.rejects(sessionIn(path)(), origin);
  }
});

it("clears what a crash left behind", async () => {
  const old = join(workDir, "jobs", "999999-abc");
  await mkdir(old, { recursive: true });
  await writeFile(join(old, "original"), "x");
  await start([]);
  assert(!existsSync(old));
});

it("reads its settings, and refuses ones that make no sense", () => {
  const config = readConfig({ ALM_SESSION_FILE: "/studio/session.json", ALM_CONCURRENCY: "derive=2,render=0" });
  assert.equal(config.sessionFile, "/studio/session.json");
  assert.deepEqual([...config.slots], [["derive", 2], ["render", 0]]);
  assert.throws(() => readConfig({ ALM_CONCURRENCY: "derive:2" }), /ALM_CONCURRENCY/);
  // The desktop app's own, unless a setting moves the folder it is in.
  assert.match(readConfig({}).sessionFile, /spaghettisoft.alm.data.session\.json$/);
  assert.equal(readConfig({ ALM_DATA_DIR: "/elsewhere" }).sessionFile, join("/elsewhere", "session.json"));
  assert.equal(readConfig({ ALM_WORK_DIR: "/elsewhere" }).workDir, resolve("/elsewhere"));
  assert.match(readConfig({}).workDir, /spaghettisoft.alm.work$/);
});

/** Loading a model fails here, because there is no such program. */
const nowhere = new URL("./no-such-program.ts", import.meta.url);
const warmBoth = async (stopping: AbortSignal, speaker: Speaker, listener: Listener) => {
  for (const job of [voice, transcribe]) await job.warm?.({ speaker, listener } as unknown as Tools, stopping);
};

it("loads no model once it is stopping, because nobody would close it", async () => {
  const both = [new Speaker(nowhere), new Listener(nowhere)] as const;
  await assert.rejects(warmBoth(new AbortController().signal, ...both), /process stopped/);
  await warmBoth(AbortSignal.abort(), ...both);
});

it("doesn't download a voice model just because it starts", async () => {
  const before = process.env.ALM_TOOLS_DIR;
  process.env.ALM_TOOLS_DIR = join(workDir, "no-models");
  try {
    await warmBoth(new AbortController().signal, new Speaker(nowhere, () => chosenVoice()), new Listener(nowhere, () => chosenEar()));
    assert(!existsSync(join(workDir, "no-models")));
  } finally {
    if (before === undefined) delete process.env.ALM_TOOLS_DIR;
    else process.env.ALM_TOOLS_DIR = before;
  }
});

it("keeps the last few logs and no more", async () => {
  const path = join(workDir, "worker.log");
  for (let count = 1; count <= 7; count++) {
    await writeFile(path, `log ${count}`);
    rotate(path);
  }
  const kept = await Promise.all([1, 2, 3, 4].map((age) => readFile(`${path}.${age}`, "utf8")));
  assert.deepEqual(kept, ["log 7", "log 6", "log 5", "log 4"]);
  assert(!existsSync(path) && !existsSync(`${path}.5`));
});

it("works on when its log can't be written", async () => {
  const before = process.env.ALM_LOG_FILE;
  // A folder can't be appended to, which fails like a full disk does.
  process.env.ALM_LOG_FILE = workDir;
  try {
    await start([jobType("quiet", 1, async () => ({ done: true }))]);
    assert.equal((await ended(api.add("quiet"))).status, "succeeded");
  } finally {
    if (before === undefined) delete process.env.ALM_LOG_FILE;
    else process.env.ALM_LOG_FILE = before;
  }
});

const scene = { id: "01a29c7e-0000-7000-8000-000000000001", kind: "scene", projectId: "p", rev: 3, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: { type: "owner", name: "Director" }, data: { order: "a0", title: "Old", status: "open", action: "", sound: "" } };

/** Renames the scene, which is one write. `before` runs just ahead of it. */
const renames = (type: string, before: (ctx: JobContext) => void = () => undefined) =>
  jobType(type, 1, async (ctx) => {
    before(ctx);
    return { renamed: Boolean(await ctx.writes.edit("rename", { kind: "scene", id: scene.id, projectId: "p" }, "Renamed", () => ({ title: "New" }))) };
  });

it("writes with the same id when a job runs again, and takes a used id as done", async () => {
  api.state.entities = [scene];
  await start([renames("rename")]);
  const id = api.add("rename");
  await ended(id);
  api.reports.length = 0;
  api.add("rename", {}, id);
  await ended(id);
  await ended(api.add("rename"));
  const [first, again, other] = api.changes.splice(0);
  assert.equal(first?.id, again?.id);
  assert.notEqual(first?.id, other?.id);
  api.state.reuse = true;
  try {
    const { status, result } = await ended(api.add("rename"));
    assert.deepEqual([status, result], ["succeeded", { renamed: true }]);
  } finally {
    api.state.reuse = false;
    api.changes.length = 0;
  }
});

it("asks whether it is still wanted right before it writes", async () => {
  api.state.entities = [scene];
  let why: unknown;
  await start([renames("late", ({ jobId, signal }) => {
    api.cancelled.add(jobId);
    signal.addEventListener("abort", () => (why = signal.reason));
  })]);
  api.add("late");
  await until(() => why, "the job to stop");
  assert.equal(api.changes.length, 0);
});

it("asks before it stores a file, too", async () => {
  let why: unknown;
  await start([jobType("store", 1, async (ctx) => {
    const path = join(ctx.folder, "voice.wav");
    await writeFile(path, "sound");
    api.cancelled.add(ctx.jobId);
    ctx.signal.addEventListener("abort", () => (why = ctx.signal.reason));
    await ctx.files.upload(path, { name: "voice.wav", mime: "audio/wav", workspace: "studio", projectId: null }, ctx);
    return {};
  })]);
  api.add("store");
  await until(() => why, "the job to stop");
  assert.equal(api.uploads.length, 0);
});

it("doesn't send a write again for a job that was cancelled meanwhile", async () => {
  api.state.entities = [scene];
  let id = "";
  await start([renames("again")]);
  api.state.cutNext = 1;
  api.state.onChange = () => void api.cancelled.add(id);
  try {
    id = api.add("again");
    await until(() => api.changes.length > 0, "the first try");
    await sleep(1_500);
    assert.equal(api.changes.splice(0).length, 1);
  } finally {
    delete api.state.onChange;
  }
});

it("asks again when an answer is cut off, with the same id", async () => {
  api.state.entities = [scene];
  await start([renames("cut")]);
  api.state.cutNext = 1;
  const { status, error } = await ended(api.add("cut"));
  assert.equal(status, "succeeded", error);
  const ids = api.changes.splice(0).map(({ id }) => id);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
});
