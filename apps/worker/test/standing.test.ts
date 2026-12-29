// What Settings says about the models, as far as the worker knows it.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { askWords } from "../src/agents/ask.ts";
import { Http } from "../src/http.ts";
import { reportStandings } from "../src/standing-report.ts";
import { fakeAgents } from "./fake-agents.ts";
import { signedFor, until } from "./fake-api.ts";

type Status = { models: { vendor: string; model: string; state: string; says: string; until: string | null }[]; chatgpt: Used | null; allowances: Record<string, Used> };
type Used = { windows: { usedPercent: number; minutes: number | null }[]; drawUntil: number };

const folder = await mkdtemp(join(tmpdir(), "alm-standing-"));
const agents = await fakeAgents(folder);
const heard: { path: string; agent: unknown; body: Status }[] = [];
const server = createServer(async (request, response) => {
  let text = "";
  for await (const chunk of request) text += String(chunk);
  heard.push({ path: `${request.method} ${request.url}`, agent: request.headers["x-alm-agent"], body: JSON.parse(text) as Status });
  response.writeHead(204).end();
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
after(async () => {
  server.close();
  await rm(folder, { recursive: true, force: true });
});
const http = new Http(signedFor(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), "worker");
const states = (): string => (heard.at(-1)?.body.models ?? []).filter(({ vendor }) => !["ollama", "lmstudio"].includes(vendor)).map(({ vendor, state }) => `${vendor} ${state}`).join(", ");
const WEEK = { rateLimits: { primary: { usedPercent: 42, resetsAt: 1_798_322_338, windowDurationMins: 10_080 }, secondary: null } };

it("says who is signed in without asking anybody anything, and follows what happens later", async () => {
  await agents.play([{ left: WEEK }, { signedOut: "agy" }]);
  const stop = new AbortController();
  const limits = { folder, signal: new AbortController().signal, minutes: 1 };
  const claude = { vendor: "anthropic", model: "claude-test", effort: "low" } as const;
  try {
    reportStandings({ http, workDir: folder, drawUntil: 80, signal: stop.signal, lookMs: 300, togetherMs: 10 });
    await until(() => heard.length > 0, "the first report");
    assert.deepEqual([heard[0]?.path, heard[0]?.agent], ["PUT /api/worker/status", "worker"]);
    assert.equal(states(), "anthropic ready, openai ready, google signIn");
    assert.match(heard[0]?.body.models[0]?.model ?? "", /^claude-/);
    assert.deepEqual(heard[0]?.body.chatgpt?.windows.map(({ usedPercent, minutes }) => [usedPercent, minutes]), [[42, 10_080]]);
    assert.equal(heard[0]?.body.chatgpt?.drawUntil, 80);
    assert.deepEqual(await agents.requests(), [], "Nobody was asked for an answer.");

    // He signs in, and Claude runs out while it works. Being signed in doesn't make that good again.
    await agents.play([{ fail: "You've hit your usage limit." }, { left: WEEK }]);
    await assert.rejects(askWords({ model: claude, role: "", prompt: "A toaster." }, limits));
    await until(() => states() === "anthropic limit, openai ready, google ready", "Claude to run out");
    const seen = heard.length;
    await until(() => heard.length > seen + 1, "two more looks");
    assert.equal(states(), "anthropic limit, openai ready, google ready");

    // An answer says it works again.
    await agents.play([{ say: "Toast." }, { left: WEEK }]);
    await askWords({ model: claude, role: "", prompt: "A toaster." }, limits);
    await until(() => states() === "anthropic ready, openai ready, google ready", "Claude to work");

    // Whoever draws has a week of their own.
    await agents.play([{ left: WEEK }, { geminiLeft: [{ window: "weekly", fraction: 0.3 }, { window: "5h", fraction: 0.9 }] }]);
    await until(() => heard.at(-1)?.body.allowances.google !== undefined, "what is left of Gemini");
    assert.deepEqual(heard.at(-1)?.body.allowances.google?.windows.map(({ usedPercent, minutes }) => [usedPercent, minutes]), [[70, 10_080], [10, 300]]);
    assert.deepEqual(heard.at(-1)?.body.allowances.codex, heard.at(-1)?.body.chatgpt);
    assert.deepEqual(await agents.requests(), []);
  } finally {
    stop.abort();
  }
  await until(async () => !(await readdir(folder)).some((name) => name.startsWith("look-")), "the last look to clean up");
});
