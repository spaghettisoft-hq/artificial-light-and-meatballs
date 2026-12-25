// API keys go from the app to the worker over its input, and nowhere else.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, describe, it, mock, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { SecretPipe, type SecretQuestion, secrets, useSecrets } from "../src/providers/secrets.ts";
import { until } from "./fake-api.ts";

const KEY = "sk-only-over-the-pipe";
const folder = await mkdtemp(join(tmpdir(), "alm-secrets-"));
after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));

describe("the pipe for keys", () => {
  const open = (patienceMs?: number): { pipe: SecretPipe; asked: SecretQuestion[] } => {
    const asked: SecretQuestion[] = [];
    return { asked, pipe: new SecretPipe((question) => asked.push(question), patienceMs) };
  };

  it("gives each question its own answer, in any order", async () => {
    const { pipe, asked } = open();
    const both = Promise.all([pipe.get("openai"), pipe.get("xai"), pipe.get("fal")]);
    assert.deepEqual(asked.map(({ type, slot }) => [type, slot]), [["secret", "openai"], ["secret", "xai"], ["secret", "fal"]]);
    assert.equal(new Set(asked.map(({ id }) => id)).size, 3);
    const [openai, xai, fal] = asked.map(({ id }) => id);
    assert.equal(pipe.hear({ id: "somebody else's", value: "no" }), false);
    assert.equal(pipe.hear({ value: "no" }), false);
    assert.equal(pipe.hear({ id: xai, value: "two" }), true);
    assert.equal(pipe.hear({ id: xai, value: "again" }), false, "one answer is enough");
    pipe.hear({ id: fal, value: null });
    pipe.hear({ id: openai, value: "one" });
    assert.deepEqual(await both, ["one", "two", undefined]);
  });

  it("doesn't wait forever, or for an app that is gone", async () => {
    await assert.rejects(open(20).pipe.get("openai"), /API key for openai in time/);
    const { pipe, asked } = open();
    const [waiting, stopped] = [pipe.get("openai"), new AbortController()];
    const dropped = pipe.get("xai", stopped.signal);
    stopped.abort(new Error("The job is over."));
    await assert.rejects(dropped, /job is over/);
    assert.equal(pipe.hear({ id: asked[1]?.id, value: KEY }), false);
    pipe.close();
    await assert.rejects(waiting, /ALM is gone/);
    await assert.rejects(pipe.get("openai"), /ALM is gone/);
    assert.equal(asked.length, 2);
  });

  it("fails only through its promise, and leaves nothing behind", async () => {
    const { pipe, asked } = open();
    for (const reason of [new Error("The job is over."), "a word that is no error"]) {
      // Without an `await`, a throw would go past the `catch`.
      const problem = await pipe.get("openai", AbortSignal.abort(reason)).catch((error: unknown) => error);
      assert(problem instanceof Error);
      assert.match(problem.message, reason instanceof Error ? /job is over/ : /Nobody waits/);
    }
    assert.deepEqual([asked.length, pipe.waiting.size], [0, 0], "nobody was asked");

    const [cleared, stopped] = [mock.method(globalThis, "clearTimeout"), new AbortController()];
    const unheard = mock.method(stopped.signal, "removeEventListener");
    try {
      const broken = new SecretPipe(() => {
        throw new Error("The pipe is closed.");
      });
      const problem = await broken.get("openai", stopped.signal).catch((error: unknown) => error);
      assert(problem instanceof Error);
      assert.match(problem.message, /pipe is closed/);
      assert.equal(broken.waiting.size, 0);
      assert.equal(cleared.mock.callCount(), 1, "the timer is gone");
      assert.equal(unheard.mock.callCount(), 1, "and so is the listener");
    } finally {
      cleared.mock.restore();
    }
  });

  it("is the only source, and without one there are no keys", async () => {
    process.env.OPENAI_API_KEY = KEY;
    const fetched = mock.method(globalThis, "fetch", () => assert.fail("A key never comes over HTTP."));
    try {
      assert.equal(await secrets.get("openai"), undefined);
      const back = useSecrets({ get: async (slot) => `made up for ${slot}` });
      assert.equal(await secrets.get("openai"), "made up for openai");
      back();
      assert.equal(await secrets.get("openai"), undefined);
      assert.equal(fetched.mock.callCount(), 0);
    } finally {
      fetched.mock.restore();
      delete process.env.OPENAI_API_KEY;
    }
  });
});

describe("a supervised worker", () => {
  async function launch(test: TestContext, slots: string) {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./supervised-probe.ts", import.meta.url))], {
      cwd: folder,
      // The environment of whoever starts ALM may have keys of its own. They go no further either.
      env: { PATH: process.env.PATH, HOME: folder, PROBE_SLOTS: slots, OPENAI_API_KEY: "sk-from-a-shell", ANTHROPIC_API_KEY: "sk-from-a-shell" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const messages: { type: string; id: string; slot: string }[] = [];
    let [said, logs] = ["", ""];
    child.stdout.on("data", (chunk: Buffer) => (said += chunk));
    child.stderr.on("data", (chunk: Buffer) => (logs += chunk));
    createInterface({ input: child.stdout }).on("line", (line) => messages.push(JSON.parse(line)));
    const closed = once(child, "close").then(([code]) => code as number | null);
    test.after(async () => {
      child.kill("SIGKILL");
      await closed;
    });
    const tell = (message: object): void => void child.stdin.write(`${JSON.stringify(message)}\n`);
    const questions = () => messages.filter(({ type }) => type === "secret");
    await until(() => messages[0]?.type === "hello", "a hello");
    return { child, tell, questions, messages, closed, everything: () => said + logs, probe: () => /\{"probe":.*\}/.exec(logs)?.[0] };
  }

  it("asks for a key on its output, hears it on its input, and shows it to nobody", async (test) => {
    const worker = await launch(test, "openai,xai");
    assert.equal(worker.questions().length, 0, "not before it is told to start");
    worker.tell({ type: "start" });
    await until(() => worker.questions().length === 2, "both questions");
    const [openai, xai] = worker.questions();
    assert.deepEqual(openai, { type: "secret", id: openai?.id, slot: "openai" });
    worker.tell({ type: "secret", id: "nobody's", value: KEY });
    worker.tell({ type: "secret", id: xai?.id, value: null });
    worker.tell({ type: "secret", id: openai?.id, value: KEY });
    const found = JSON.parse(await until(() => worker.probe(), "what the worker found"));
    assert.deepEqual(found.probe, { letters: KEY.length, others: [null], mine: false, theirs: false, childRan: true });
    // The program it started got none of the keys in the environment either, and the group was still announced.
    assert(!worker.everything().includes(KEY));
    assert(!worker.everything().includes("sk-from-a-shell"));
    assert(worker.messages.some(({ type }) => type === "group"));

    // The app goes away while the worker waits for another.
    await until(() => worker.questions().length === 3, "one more question");
    worker.child.stdin.end();
    assert.equal(await worker.closed, 0);
    assert(!worker.everything().includes(KEY));
    assert.deepEqual(await readdir(folder), [], "nothing is on the disk");
  });
});
