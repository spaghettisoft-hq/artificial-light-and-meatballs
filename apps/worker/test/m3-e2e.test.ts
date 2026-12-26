// Every way to a provider, from the director's key to the bill: the real API on a throwaway database, the real worker as the
// app starts it, and fakes on this machine for everybody outside. Nothing here costs anything.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type DataOf, newId, parseEntities, syncResponse } from "../../web/src/protocol/index.ts";
import type { ProviderCap } from "../../web/src/protocol/settings.ts";
import { FileCache } from "../../../engines/cache.ts";
import { Files } from "../src/files.ts";
import { Http } from "../src/http.ts";
import { fakeAgents } from "./fake-agents.ts";
import { signedFor, until } from "./fake-api.ts";
import { quietly } from "./quiet.ts";

const KEY = "sk-made-up-for-the-whole-way-0123456789";
const PRIVATE = "This film is in your Private workspace, so it can only use a local model on this computer.";
const folder = await mkdtemp(join(tmpdir(), "alm-m3-"));
const agents = await fakeAgents(join(folder, "agents"));
await agents.play([{ left: { ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 5, resetsAt: null }, secondary: null } }, fail: "Nobody was to ask this one." }]);

type Heard = { who: string; method: string; path: string; key: string | undefined; body: { model?: string; messages?: { content: unknown }[]; response_format?: unknown } };
const heard: Heard[] = [];
const questionsTo = (who: string): Heard[] => heard.filter((one) => one.who === who && one.method === "POST");
type Play = (response: ServerResponse, asked: string) => void;
let play: Play = () => assert.fail("Nobody said what to answer.");

/** Everybody outside, each under a path of their own, and Ollama. */
const outside = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  const [, who = "", ...rest] = (request.url ?? "").split("/");
  heard.push({ who, method: request.method ?? "", path: `/${rest.join("/")}`, key: request.headers.authorization, body: body ? JSON.parse(body) : {} });
  if (request.method === "GET") return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "nomic-embed-text" }, { id: "llama5:8b" }] }));
  play(response, body);
});
await new Promise<void>((done) => outside.listen(0, "127.0.0.1", done));
const fakes = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
const ADDRESSES = { "https://api.openai.com/v1": `${fakes}/openai`, "https://queue.fal.run": `${fakes}/fal`, "https://api.fal.ai/v1": `${fakes}/fal`, "http://127.0.0.1:11434/v1": `${fakes}/ollama`, "http://127.0.0.1:1234/v1": `${fakes}/lmstudio` };

const PITCH = { title: "The Long Boil", premise: "A pot that never boils.", parts: [{ rows: ["R1"], name: "The pot", what: "She waits.", approach: "", lines: [{ row: "R1", speaker: "Karen", text: "It has been a while.", action: "" }] }], why: "Everybody has waited." };
const say = (text: string, usage?: object): Play => (response) => {
  const events = [{ choices: [{ delta: { content: text }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, ...(usage ? [{ choices: [], usage }] : [])];
  response.writeHead(200, { "content-type": "text/event-stream" }).end(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
};
/** 10,000 tokens read at 8 dollars for a million and 5,000 written at 40, which is 28 cents. */
const COST = 28;
const usage = { prompt_tokens: 10_000, completion_tokens: 5_000, total_tokens: 15_000 };

type Stack = { api: string; direct: string; sessionFile: string; dataDir: string };
let stack: Stack;
let everything = "";
const asked: string[] = [];
const stops: (() => Promise<void>)[] = [];

before(async () => {
  const script = fileURLToPath(new URL("../../../scripts/dev-stack.mjs", import.meta.url));
  const api = spawn(process.execPath, [script, "--json", "--web", "none", "--no-seed"], { stdio: ["ignore", "pipe", quietly] });
  const apiGone = new Promise<void>((resolve) => api.once("exit", () => resolve()));
  stops.push(async () => {
    api.kill("SIGTERM");
    await apiGone;
  });
  stack = await new Promise<Stack>((resolve, reject) => {
    api.stdout?.once("data", (line: Buffer) => resolve(JSON.parse(line.toString()) as Stack));
    void apiGone.then(() => reject(new Error("The dev stack didn't start.")));
  });

  await startWorker();
});

/** The app's part: it starts the worker, tells it to begin, and hands over the keys it asks for. */
let crashWorker: () => Promise<void> = async () => assert.fail("There is no worker yet.");
async function startWorker(): Promise<void> {
  const before = everything.length;
  const source = (path: string): string => new URL(path, import.meta.url).href;
  const worker = spawn(process.execPath, ["--import", source("../src/resolve.ts"), "--import", source("./outside.ts"), fileURLToPath(source("../src/main.ts")), "--supervised"], {
    env: {
      // Its log comes here too, so that this test can look for the key in it.
      ...process.env, ALM_LOG_FILE: undefined, ALM_SESSION_FILE: stack.sessionFile, ALM_WORK_DIR: join(folder, "work"), ALM_WORKER_NAME: "mini", ALM_TEST_OUTSIDE: JSON.stringify(ADDRESSES),
      ALM_CONCURRENCY: "derive=0,voice=0,render=0,export=0,transcribe=0,icon=0,draw=0,produce=0", ALM_DRAIN_SECONDS: "2",
      ALM_HIGGSFIELD: fileURLToPath(new URL("./fake-higgsfield.mjs", import.meta.url)), HIGGSFIELD_FAKE_LEDGER: join(folder, "ledger"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const workerGone = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  crashWorker = async () => {
    worker.kill("SIGKILL");
    await workerGone;
  };
  stops.push(async () => {
    worker.stdin.end();
    const late = setTimeout(() => worker.kill("SIGKILL"), 10_000);
    await workerGone;
    clearTimeout(late);
  });
  for (const stream of [worker.stdout, worker.stderr]) stream.on("data", (chunk: Buffer) => (everything += chunk));
  const tell = (message: object): void => void worker.stdin.write(`${JSON.stringify(message)}\n`);
  createInterface({ input: worker.stdout }).on("line", async (line) => {
    const message = JSON.parse(line) as { type: string; id: string; slot: string };
    if (message.type === "hello") tell({ type: "start" });
    if (message.type !== "secret") return;
    asked.push(message.slot);
    const file = join(stack.dataDir, "secrets.json");
    const { keys = {} } = existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as { keys?: Record<string, string | null> }) : {};
    tell({ type: "secret", id: message.id, value: keys[message.slot] ?? null });
  });
  await until(() => everything.includes('"ready"', before), "the worker to be ready");
}
after(async () => {
  for (const stop of stops.reverse()) await stop();
  outside.closeAllConnections();
  outside.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
});

/** The director's page, or an agent when it says so. */
async function call(method: string, path: string, body?: object, agent?: string): Promise<{ status: number; said: any; text: string }> {
  const response = await fetch(stack.api + path, { method, headers: { "x-alm": "1", ...(body && { "content-type": "application/json" }), ...(agent && { "x-alm-agent": agent }) }, ...(body && { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, said: text ? JSON.parse(text) : undefined, text };
}
async function ok(method: string, path: string, body?: object): Promise<any> {
  const { status, said, text } = await call(method, path, body);
  assert.ok(status < 300, `${method} ${path}: ${status} ${text}`);
  return said;
}
const capOf = async (provider: string): Promise<ProviderCap> => (await ok("GET", "/api/providers/caps")).caps.find((cap: ProviderCap) => cap.provider === provider);
const month = async (): Promise<[spent: number, reserved: number, left: number]> => {
  const { spentHundredths, reservedHundredths, remainingHundredths } = await capOf("openai");
  return [spentHundredths, reservedHundredths, remainingHundredths];
};
const setCap = (cents: number | null) => ok("PUT", "/api/providers/openai/cap", { capHundredths: cents });
const choose = (writers: string[], editor: string) => ok("PATCH", "/api/settings", { writers, editor });

async function film(workspace: "studio" | "private"): Promise<string> {
  const id = newId();
  const data = { type: "commercial", title: "The Long Boil", idea: "Karen waits for a pot to boil.", stage: "idea", workspace, fps: 24, aspect: "16:9", archived: false };
  await ok("POST", "/api/changes", { id: newId(), label: "Film", ops: [{ op: "create", kind: "project", id, projectId: null, data }] });
  return id;
}
async function jobAt(id: string): Promise<DataOf<"job">> {
  const http = new Http(signedFor(stack.api), "tester");
  return until(async () => {
    const { entities } = await http.json(syncResponse, "/api/sync?scope=studio&since=1");
    const job = parseEntities(entities).find((one) => one.id === id);
    return job?.kind === "job" && ["succeeded", "failed", "cancelled"].includes(job.data.status) && job.data;
  }, "the job to end");
}
function inDatabase<T>(work: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(join(stack.dataDir, "studio.db"), { timeout: 5_000 });
  try {
    return work(database);
  } finally {
    database.close();
  }
}
/** A lease lasts a minute, and nobody renews this one any more. */
const expireLease = (job: string) => inDatabase((database) => database.prepare("update job_leases set expires_at = 0 where job_id = ?").run(job));
const lastCharge = () => inDatabase((database) => ({ ...database.prepare("select state, attempt from metered_charges order by reserved_at desc limit 1").get() }));
let round = 0;
const pitchFor = (projectId: string, writers: object[] = []) => ({ id: newId(), type: "pitch", projectId, input: { round: ++round, writers } });
async function pitch(projectId: string): Promise<DataOf<"job">> {
  const job = pitchFor(projectId);
  await ok("POST", "/api/jobs", job);
  return jobAt(job.id);
}
async function pitches(projectId: string): Promise<DataOf<"pitch">[]> {
  const { entities } = syncResponse.parse(await ok("GET", `/api/sync?scope=project&project=${projectId}`));
  return parseEntities(entities).flatMap((one) => (one.kind === "pitch" ? [one.data] : []));
}

describe("an API key and its cap, all the way", { skip: process.platform === "win32" && "Windows can't run the scripts that stand in for the tools." }, () => {
  let studio = "";
  before(async () => {
    studio = await film("studio");
  });

  it("takes the key in, and gives it back to nobody", async () => {
    const put = await call("PUT", "/api/secrets/openai", { value: KEY });
    const got = await call("GET", "/api/secrets");
    for (const { status, said, text } of [put, got]) {
      assert.equal(status, 200);
      assert.equal(said.connected.openai, true);
      assert.equal(said.connected.xai, false);
      assert.ok(!text.includes(KEY));
    }
    // By the header an agent sends, and by the only secret it can have.
    const { agent } = JSON.parse(await readFile(stack.sessionFile, "utf8")) as { agent: string };
    const asAgent = await fetch(`${stack.direct}/api/secrets`, { headers: { authorization: `Bearer ${agent}` } });
    assert.equal(asAgent.status, 403);
    for (const [method, body] of [["GET", undefined], ["PUT", { value: "sk-theirs" }], ["DELETE", {}]] as const) {
      assert.equal((await call(method, method === "GET" ? "/api/secrets" : "/api/secrets/openai", body, "scout")).status, 403, method);
    }
    assert.equal((await call("PUT", "/api/providers/openai/cap", { capHundredths: 1 }, "scout")).status, 403);
  });

  it("asks nobody without a cap", async () => {
    const refused = await call("PATCH", "/api/settings", { writers: ["openai-api"] });
    assert.deepEqual([refused.status, refused.said.error.code], [422, "needs_cap"]);
    await setCap(500);
    await choose(["openai-api"], "openai-api");
    // It was chosen, and then the director took the money away.
    await setCap(null);
    const { status, error } = await pitch(studio);
    assert.equal(status, "failed");
    assert.match(error ?? "", /cap/i);
    assert.deepEqual(heard.filter(({ who }) => who === "openai"), [], "not one request");
    assert.deepEqual(await month(), [0, 0, 0]);
  });

  it("asks once under a cap, with the key from the pipe, and pays what it cost", async () => {
    await setCap(500);
    play = say(JSON.stringify(PITCH), usage);
    const { status, error } = await pitch(studio);
    assert.equal(status, "succeeded", error);
    const [question, ...more] = questionsTo("openai");
    assert.deepEqual([question?.path, question?.key, more.length], ["/chat/completions", `Bearer ${KEY}`, 0]);
    assert.ok(asked.includes("openai"), "It came over the pipe.");
    assert.deepEqual(await month(), [COST, 0, 500 - COST]);
    const written = (await pitches(studio)).find(({ status }) => status === "ready");
    assert.deepEqual([written?.title, written?.writer], ["The Long Boil", { vendor: "openai-api", model: "gpt-6.2-astra" }]);
  });

  it("asks nobody when the next one could cost more than is left", async () => {
    await setCap(100);
    const before = questionsTo("openai").length;
    const { status, error } = await pitch(studio);
    assert.equal(status, "failed");
    assert.match(error ?? "", /\$0\.72/, "It says how much is left.");
    assert.equal(questionsTo("openai").length, before);
    assert.deepEqual(await month(), [COST, 0, 100 - COST]);
  });

  it("gives back what a refusal didn't use, and keeps what nobody can be sure of", async () => {
    await setCap(1000);
    play = (response) => void response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: `Not with ${KEY}.` } }));
    assert.equal((await pitch(studio)).status, "failed");
    assert.deepEqual(await month(), [COST, 0, 1000 - COST]);

    const before = questionsTo("openai").length;
    play = (response) => void response.destroy();
    assert.equal((await pitch(studio)).status, "failed");
    assert.equal(questionsTo("openai").length, before + 1, "never a second time");
    const [spent, reserved] = await month();
    assert.equal(spent, COST);
    assert.ok(reserved > 100, "All it could have cost stays set aside.");
  });

  it("is never sent again after a crash, because nobody knows whether it was paid for", async () => {
    await setCap(2000);
    const [spent, reserved] = await month();
    const before = questionsTo("openai").length;
    const { said: job } = await call("POST", "/api/jobs", pitchFor(studio));
    const id: string = job.entities[0].id;
    // The question is there, and nobody ever hears the answer.
    play = () => undefined;
    await until(() => questionsTo("openai").length > before, "the question");
    await crashWorker();
    const [, held] = await month();
    assert.ok(held > reserved, "It is set aside.");

    assert.deepEqual(lastCharge(), { state: "reserved", attempt: 1 });
    expireLease(id);
    // This one would be answered, if anybody asked.
    play = say(JSON.stringify(PITCH), usage);
    await startWorker();
    const { status, attempt, error } = await jobAt(id);
    assert.deepEqual([status, attempt], ["failed", 2]);
    assert.match(error ?? "", /^OpenAI API may already have been paid for this/);
    assert.equal(questionsTo("openai").length, before + 1, "one question, and never two");
    assert.deepEqual(lastCharge(), { state: "unknown", attempt: 1 });
    assert.deepEqual(await month(), [spent, held, 2000 - spent - held], "All it could have cost stays set aside.");
  });

  it("has nobody else take over as editor when the cap is reached, or after a crash", async () => {
    const story = await film("studio");
    await setCap(5000);
    play = say(JSON.stringify(PITCH), usage);
    const { status, error } = await pitch(story);
    assert.equal(status, "succeeded", error);
    const [asked, agentsBefore] = [questionsTo("openai").length, (await agents.requests()).length];
    const edit = async (): Promise<string> => {
      const id = newId();
      await ok("POST", "/api/jobs", { id, type: "write", projectId: story, input: { from: "drafts", round } });
      return id;
    };
    const [spent, reserved] = await month();
    await setCap(spent + reserved + 1);
    const refused = await jobAt(await edit());
    assert.equal(refused.status, "failed");
    assert.match(refused.error ?? "", /has \$0\.01 left/);
    assert.equal(questionsTo("openai").length, asked);

    await setCap(5000);
    play = () => undefined;
    const id = await edit();
    await until(() => questionsTo("openai").length > asked, "the editor's question");
    await crashWorker();
    expireLease(id);
    await startWorker();
    const again = await jobAt(id);
    assert.equal(again.status, "failed");
    assert.match(again.error ?? "", /^OpenAI API may already have been paid for this/);
    assert.equal(questionsTo("openai").length, asked + 1);
    assert.equal((await agents.requests()).length, agentsBefore, "Neither Claude, GPT nor Gemini heard of it.");
  });

  it("never lets the key out of the pipe", async () => {
    assert.ok(!everything.includes(KEY));
    assert.ok(!(await call("GET", "/api/sync?scope=studio")).text.includes(KEY));
    for (const { body } of heard) assert.ok(!JSON.stringify(body).includes(KEY));
  });
});

describe("dollars and credits", { skip: process.platform === "win32" && "Windows can't run the script that stands in for the CLI." }, () => {
  let studio = "";
  let shot = "";
  const recipes = {
    fal: { provider: "fal", model: "google/nano-banana-3", prompt: "A pot.", params: {}, referenceAssetIds: [] },
    higgsfield: { provider: "higgsfield", model: "kling4_0", prompt: "good", params: {}, referenceAssetIds: [] },
  };
  const quote = async (...providers: (keyof typeof recipes)[]) => {
    const id = newId();
    const answer = await call("POST", "/api/quotes", { id, projectId: studio, items: providers.map((provider) => ({ shotId: shot, recipe: recipes[provider] })) });
    return { id, ...answer };
  };
  before(async () => {
    studio = await film("studio");
    shot = newId();
    const scene = newId();
    await ok("POST", "/api/changes", { id: newId(), label: "Shot", ops: [
      { op: "create", kind: "scene", id: scene, projectId: studio, data: { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" } },
      { op: "create", kind: "shot", id: shot, projectId: studio, data: { sceneId: scene, order: "a0", beatIds: [], title: "The pot", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 } },
    ] });
    await ok("PUT", "/api/secrets/fal", { value: KEY });
  });

  it("stay apart, from the price to the approval", async () => {
    const prices: Record<string, number> = {};
    const approvals: Record<string, string> = {};
    for (const provider of ["fal", "higgsfield"] as const) {
      const { id, status, text } = await quote(provider);
      assert.equal(status, 200, text);
      const job = await jobAt(id);
      assert.equal(job.status, "succeeded", job.error);
      const [price = 0] = job.result?.centicredits as number[];
      assert.ok(price > 0);
      prices[provider] = price;
      const approval = newId();
      approvals[provider] = approval;
      await ok("POST", "/api/approvals", { id: approval, quoteId: id, capCenticredits: price, reason: "One" });
    }
    const { entities } = syncResponse.parse(await ok("GET", "/api/sync?scope=studio"));
    const kept = parseEntities(entities).flatMap((one) => (one.kind === "approval" ? [one.data] : []));
    assert.deepEqual(kept.map(({ provider, capCenticredits }) => [provider, capCenticredits]).toSorted(), Object.entries(prices).toSorted());
    // What each was called in the history has its own unit in it.
    const labelOf = async (provider: string): Promise<string> => (await ok("GET", `/api/entities/${approvals[provider]}/history`)).at(-1).label;
    assert.match(await labelOf("fal"), /\$\d+\.\d\d on fal/);
    assert.match(await labelOf("higgsfield"), /credits? on higgsfield/);

    // One request is for one provider, and money for one buys nothing from the other.
    const both = await quote("fal", "higgsfield");
    assert.equal(both.status, 422, both.text);
    const other = await quote("higgsfield");
    await jobAt(other.id);
    await ok("POST", `/api/approvals/${approvals.higgsfield}/decide`, { decision: "declined" });
    // The one for fal.ai holds, so nothing but the provider can be wrong.
    const { data: approved } = (await ok("POST", `/api/approvals/${approvals.fal}/decide`, { decision: "approved" })).entities.find((one: { id: string }) => one.id === approvals.fal);
    assert.equal(approved.status, "approved");
    const { status, said } = await call("POST", `/api/approvals/${approvals.fal}/jobs`, { quoteId: other.id });
    assert.deepEqual([status, said.error], [422, { code: "needs_approval", message: "That approval is only for fal." }]);
    assert.deepEqual(questionsTo("fal"), [], "A price from fal.ai is worked out here.");
  });
});

describe("a film in the private workspace", { skip: process.platform === "win32" && "Windows can't run the scripts that stand in for the tools." }, () => {
  it("goes to nobody outside, whoever the settings and the job name", async () => {
    const hidden = await film("private");
    await setCap(5000);
    // Every 30 seconds the worker looks for local models by itself. That look may fall in here, and nothing else may.
    const nonProbes = () => heard.filter((one) => !(one.method === "GET" && one.path === "/models" && (one.who === "ollama" || one.who === "lmstudio")));
    const before = nonProbes().length;
    for (const writers of [["anthropic", "openai", "google"], ["openai-api"], ["anthropic"]]) {
      await choose(writers, writers[0] ?? "");
      const { status, said } = await call("POST", "/api/jobs", pitchFor(hidden));
      assert.deepEqual([status, said.error], [422, { code: "private_workspace", message: PRIVATE }], writers.join());
    }
    await choose(["ollama"], "ollama");
    for (const vendor of ["anthropic", "openai", "google", "openai-api", "xai"]) {
      const { status, said } = await call("POST", "/api/jobs", pitchFor(hidden, [{ vendor, model: "" }]));
      assert.deepEqual([status, said.error.code], [422, "private_workspace"], vendor);
    }
    assert.deepEqual(nonProbes().slice(before), []);
  });

  it("is written by the model on this machine, and by nobody else", async () => {
    const hidden = await film("private");
    // The studio's own films keep their writer.
    await choose(["openai-api", "ollama"], "openai-api");
    const [paid, agentsBefore] = [questionsTo("openai").length, (await agents.requests()).length];
    play = say(JSON.stringify(PITCH));
    const { status, error } = await pitch(hidden);
    assert.equal(status, "succeeded", error);
    let mine = questionsTo("ollama");
    assert.deepEqual(mine.map(({ path, key, body }) => [path, key, body.model]), [["/chat/completions", undefined, "llama5:8b"]]);
    assert.match(JSON.stringify(mine[0]?.body.messages), /Karen waits for a pot to boil/);
    assert.deepEqual((await pitches(hidden)).map(({ writer, status }) => [writer.vendor, writer.model, status]), [["ollama", "llama5:8b", "ready"]]);

    // With a picture, too. This model can only read, which nobody knows until it is asked, so it writes from the words.
    const http = new Http(signedFor(stack.api), "tester");
    const dot = join(folder, "dot.png");
    await writeFile(dot, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    const assetId = await new Files(http, new FileCache(join(folder, "mine"))).upload(dot, { name: "dot.png", mime: "image/png", workspace: "private", projectId: hidden, rights: "cleared" });
    const reference = { title: "A pot", borrow: "The light", assetId };
    await ok("POST", "/api/changes", { id: newId(), label: "Reference", ops: [{ op: "create", kind: "reference", id: newId(), projectId: hidden, data: reference }] });
    play = (response, asked) => {
      if (asked.includes("data:image/")) response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "this model is missing data required for image input" } }));
      else say(JSON.stringify(PITCH))(response, asked);
    };
    const seen = await pitch(hidden);
    assert.equal(seen.status, "succeeded", seen.error);
    assert.deepEqual(questionsTo("ollama").slice(mine.length).map(({ body }) => JSON.stringify(body).includes("data:image/")), [true, false], "once with it, and once without");

    // Cutting it into scenes is usually Claude's part, with two others to stand in. Here it is Ollama's, or nobody's.
    mine = questionsTo("ollama");
    play = say("{}");
    const job = { id: newId(), type: "write", projectId: hidden, input: { from: "idea" } };
    await ok("POST", "/api/jobs", job);
    assert.equal((await jobAt(job.id)).status, "failed", "This model can't do it, and nobody took over.");
    assert.ok(questionsTo("ollama").length > mine.length);
    // The crew needs ALM's tools, and says that this one can't use them.
    const crew = { id: newId(), type: "crew", projectId: hidden, input: { prompt: "Make it shorter.", context: {} } };
    await ok("POST", "/api/jobs", crew);
    assert.match((await jobAt(crew.id)).error ?? "", /^Ollama can't use ALM's tools/);

    assert.equal(questionsTo("openai").length, paid);
    assert.equal((await agents.requests()).length, agentsBefore, "Neither Claude, GPT nor Gemini heard of it.");
    assert.doesNotMatch(everything, /WENT OUTSIDE/);
  });
});
