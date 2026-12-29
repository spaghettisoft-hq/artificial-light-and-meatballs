// The worker's own last word on what may leave: a job that stays here reaches nobody outside, whoever it wants to ask. And
// how an adapter gets its key, right before each call.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";
import { newId } from "../../web/src/protocol/index.ts";
import { askWords } from "../src/agents/ask.ts";
import { drawFrame } from "../src/agents/draw.ts";
import { MODELS, withStandIns, writerAt } from "../src/agents/models.ts";
import { openSession } from "../src/agents/session.ts";
import { known } from "../src/agents/standing.ts";
import { AgentError, CantSee, type Model } from "../src/agents/types.ts";
import { readConfig } from "../src/config.ts";
import { Stacks } from "../src/crew/stacks.ts";
import { Refused } from "../src/http.ts";
import { providerOf } from "../src/jobs/order.ts";
import { connect } from "../src/providers/index.ts";
import { stayingHere } from "../src/providers/local.ts";
import { meter, MeterRefused, meterAt, useMeter } from "../src/providers/meter.ts";
import { NotSent, type Order } from "../src/providers/provider.ts";
import { adapterFor } from "../src/providers/registry.ts";
import { useSecrets } from "../src/providers/secrets.ts";
import { firstWho } from "../src/writers/editor.ts";
import { fakeAgents } from "./fake-agents.ts";
import { fakeService, json } from "./fake-service.ts";
import "./quiet.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-local-"));
after(() => rm(folder, { recursive: true, force: true }));
const agents = await fakeAgents(folder);
const signal = new AbortController().signal;
const limits = { folder, signal, minutes: 1 };
const here = { provider: "ollama" };
const notOnWindows = process.platform === "win32" && "Windows can't run the scripts that stand in for the tools.";

let models = ["nomic-embed-text", "llama5:8b"];
let isBlind = false;
const { url, heard } = await fakeService(({ method, path, body }, response) => {
  if (method === "GET") return json(response, 200, { data: models.map((id) => ({ id })) });
  if (path.startsWith("/fal")) return json(response, 200, { request_id: "r-1" });
  if (isBlind && body.includes("data:image/")) return json(response, 400, { error: "Model does not support images. Please use a model that does." });
  json(response, 200, { choices: [{ message: { content: "From here." }, finish_reason: "stop" }] });
});
const real = globalThis.fetch;
beforeEach(async () => {
  models = ["nomic-embed-text", "llama5:8b"];
  isBlind = false;
  heard.length = 0;
  await agents.play([{ say: "From outside." }]);
  mock.method(globalThis, "fetch", (input: string, init?: RequestInit) => {
    const [, who] = /^(?:http:\/\/127\.0\.0\.1:11434|https:\/\/queue\.(fal)\.run)/.exec(input) ?? assert.fail(`${input} is outside.`);
    return real(input.replace(/^https?:\/\/[^/]+/, who ? `${url}/${who}` : url), init);
  });
});
afterEach(() => mock.restoreAll());
const questions = () => heard.filter(({ method }) => method === "POST");
const outside = async () => (await agents.requests()).length;

describe("a job that stays here", { skip: notOnWindows }, () => {
  it("has the model on this machine do what somebody outside usually does", async () => {
    const ask = { model: MODELS.script, role: "", prompt: "A toaster." };
    assert.equal(await askWords(ask, limits), "From outside.");
    const before = await outside();
    assert.equal(await stayingHere(here, () => askWords(ask, limits)), "From here.");
    const session = await stayingHere(here, () => openSession(MODELS.card, { role: "", folder }));
    assert.equal(await session.ask("a", "He walks in."), "From here.");
    await session.close();
    assert.deepEqual(questions().map(({ body }) => JSON.parse(body).model), ["llama5:8b", "llama5:8b"], "and never the one that can't write");
    assert.equal(await outside(), before);
  });

  it("looks at pictures with the model here, and says when that one can't", async () => {
    const picture = join(folder, "dot.png");
    await writeFile(picture, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    const look = () => stayingHere(here, () => askWords({ model: MODELS.critic, role: "", prompt: "What is wrong with it?", images: [picture] }, limits));
    assert.equal(await look(), "From here.");
    assert.match(questions()[0]?.body ?? "", /data:image\/png/);
    isBlind = true;
    await assert.rejects(look(), (error) => error instanceof CantSee && /^llama5:8b, the local model in Ollama, can't look at pictures\. Pick one there that can/.test(error.message));
    assert.equal(questions().length, 2, "It would only say the same again.");
    assert.equal(known().standings.get("ollama")?.state, "ready", "It still writes.");
    assert.equal(await outside(), 0);
  });

  it("has no stand-in", async () => {
    assert.equal(withStandIns(MODELS.script).length, 3);
    assert.deepEqual(await stayingHere(here, async () => withStandIns(MODELS.script)), [MODELS.script]);
  });

  it("asks nobody at all when nobody here can do it", async () => {
    const tries: [Parameters<typeof stayingHere>[0], () => Promise<unknown>][] = [
      [{}, () => askWords({ model: MODELS.script, role: "", prompt: "Hi" }, limits)],
      [{}, () => openSession(MODELS.card, { role: "", folder })],
      [here, () => drawFrame({ by: "codex", prompt: "A toaster", images: [], aspect: "16:9" }, { ...limits, until: 80 })],
      [here, () => drawFrame({ by: "google", prompt: "A toaster", images: [], aspect: "16:9" }, { ...limits, until: 80 })],
      [here, () => adapterFor("claude")],
      [here, () => adapterFor("openai")],
      // Somebody outside isn't local because a claim says so.
      [{ provider: "claude" }, () => askWords({ model: MODELS.script, role: "", prompt: "Hi" }, limits)],
      ...["higgsfield", "fal", "elevenlabs"].map((provider): [typeof here, () => Promise<unknown>] => [here, async () => providerOf({ providers: connect(readConfig({})) }, { provider, model: "m", prompt: "", params: {}, referenceAssetIds: [] })]),
    ];
    for (const [local, work] of tries) await assert.rejects(stayingHere(local, work), /has to stay on this computer/);
    assert.deepEqual([questions().length, await outside()], [0, 0]);
  });

  it("says when there is no model yet, or no program", async () => {
    models = ["nomic-embed-text"];
    await assert.rejects(stayingHere(here, () => askWords({ model: MODELS.script, role: "", prompt: "Hi" }, limits)), /Ollama has no model yet/);
    mock.method(globalThis, "fetch", () => Promise.reject(new TypeError("fetch failed")));
    await assert.rejects(writerAt("ollama", signal), (error) => error instanceof AgentError && /can't be reached/.test(error.message));
    assert.equal(await outside(), 0);
  });

  it("never goes on with a listener from before the film was private", async () => {
    const stacks = new Stacks(folder);
    try {
      assert.equal(await stacks.say("film", "a", "He walks in."), "From outside.");
      const before = await outside();
      assert.equal(await stayingHere(here, () => stacks.say("film", "b", "He walks out.")), "From here.");
      assert.equal(await outside(), before);
      await stacks.close("film");
    } finally {
      await stacks.closeAll();
    }
  });
});

describe("a key", () => {
  const order: Order = { recipe: { provider: "fal", model: "google/nano-banana-3", prompt: "A pot.", params: {}, referenceAssetIds: [] }, references: [] };
  const fal = () => connect(readConfig({})).get("fal") ?? assert.fail();

  it("is asked for right before each call, so a new one counts at once", async () => {
    let key: string | undefined = "first";
    const slots: string[] = [];
    const back = useSecrets({ get: async (slot) => (slots.push(slot), key) });
    try {
      const provider = fal();
      assert.deepEqual(slots, [], "not for connecting");
      await provider.submit(order);
      key = "second";
      await provider.submit(order);
      assert.deepEqual(questions().map(({ headers }) => headers.authorization), ["Key first", "Key second"]);
      key = undefined;
      await assert.rejects(provider.submit(order), (error) => error instanceof NotSent && /no API key/.test(error.message));
    } finally {
      back();
    }
    assert.deepEqual(slots, ["fal", "fal", "fal"]);
  });

  it("that can't be had means that nothing was sent", async () => {
    const back = useSecrets({ get: () => Promise.reject(new Error("ALM is gone, and the API keys with it.")) });
    try {
      await assert.rejects(fal().submit(order), NotSent);
      assert.equal(await fal().cancel("fal-ai/x/requests/1").catch(() => "threw"), "threw", "Nobody is told that a job was stopped.");
    } finally {
      back();
    }
    assert.equal(questions().length, 0);
  });
});

describe("the meter", () => {
  type Sent = { path: string; json: Record<string, unknown> };
  const play = (answer: (sent: Sent) => unknown) => {
    const sent: Sent[] = [];
    const http = { json: async (_: unknown, path: string, { json }: { json: Record<string, unknown> }) => {
      sent.push({ path, json });
      return answer({ path, json });
    } };
    return { sent, meter: meterAt(http as unknown as Parameters<typeof meterAt>[0]) };
  };

  const jobId = newId();
  const call = { jobId, attempt: 1, step: "script" };

  it("lets nothing out while nobody counts", async () => {
    await assert.rejects(meter.reserve("openai", 1, call, signal), /Nobody is counting/);
    const back = useMeter({ reserve: async () => ({ settle: async () => undefined }) });
    await meter.reserve("openai", 1, call, signal);
    back();
    await assert.rejects(meter.reserve("openai", 1, call, signal), /Nobody is counting/);
  });

  it("settles the very call it set money aside for, and survives a bill that doesn't arrive", async () => {
    const { sent, meter } = play(({ path }) => (path.endsWith("settle") ? Promise.reject(new Error("ALM can't be reached.")) : {}));
    const charge = await meter.reserve("openai", 150, call, signal);
    await charge.settle({ outcome: "charged", actualHundredths: 28 });
    assert.deepEqual(sent.map(({ path }) => path), ["/api/providers/openai/metered/reserve", "/api/providers/openai/metered/settle"]);
    const [first, last] = sent.map(({ json }) => json);
    assert.deepEqual([first?.attempt, first?.estimateHundredths], [1, 150]);
    assert.deepEqual(last, { chargeId: first?.chargeId, attempt: 1, outcome: "charged", actualHundredths: 28 });
  });

  it("passes on why the studio says no, and gives back what an answer that got lost may have set aside", async () => {
    for (const code of ["needs_approval", "cap_reached"]) {
      const { sent, meter } = play(({ path }) => Promise.reject(new Refused(409, code, "OpenAI API has $0.72 left this month.", {})).finally(() => path));
      await assert.rejects(meter.reserve("openai", 150, call, signal), (error) => error instanceof MeterRefused && error.trouble === "limit" && error.code === code && error.message === "OpenAI API has $0.72 left this month.");
      assert.deepEqual(sent.map(({ json }) => json.outcome), [undefined, "notSent"]);
    }
  });

  it("gives nothing back that another try may have used", async () => {
    for (const code of ["already_sent", "already_settled", "recovered"]) {
      const { sent, meter } = play(() => Promise.reject(new Refused(409, code, "It may already have been paid for.", {})));
      await assert.rejects(meter.reserve("openai", 150, { ...call, attempt: 2 }, signal), (error) => error instanceof MeterRefused && error.code === code);
      assert.equal(sent.length, 1, code);
    }
  });

  it("calls the same question the same each time its job runs, and no other one", async () => {
    const idOf = async (provider: string, asked: typeof call): Promise<unknown> => {
      const { sent, meter } = play(() => ({}));
      await meter.reserve(provider, 1, asked, signal);
      return sent[0]?.json.chargeId;
    };
    const first = await idOf("openai", call);
    assert.match(String(first), /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(await idOf("openai", { ...call, attempt: 2 }), first, "after a crash, too");
    const others = await Promise.all([idOf("xai", call), idOf("openai", { ...call, step: "pitch/0" }), idOf("openai", { ...call, jobId: newId() })]);
    assert.equal(new Set([first, ...others]).size, 4);
  });

  it("never asks for the same one twice in one try, because ALM couldn't tell", async () => {
    const { sent, meter } = play(() => ({}));
    await meter.reserve("openai", 1, call, signal);
    await assert.rejects(meter.reserve("openai", 1, call, signal), (error) => error instanceof MeterRefused && error.code === "already_sent");
    assert.equal(sent.length, 1);
  });

  it("ends the editor's round when ALM says no, and only a provider's own trouble goes to the next one", async () => {
    const editor: Model = { provider: "openai", model: "gpt-6.2-astra", effort: "medium" };
    const models = withStandIns(editor, "json");
    assert.equal(models.length, 4);
    for (const code of ["needs_approval", "cap_reached", "already_sent"]) {
      const asked: unknown[] = [];
      const { meter } = play(() => Promise.reject(new Refused(409, code, "OpenAI API has $0.72 left this month.", {})));
      const round = firstWho(models, async (model) => {
        asked.push(model.provider);
        await meter.reserve("openai", 150, call, signal);
      });
      await assert.rejects(round, (error) => error instanceof MeterRefused && error.message === "OpenAI API has $0.72 left this month.");
      assert.deepEqual(asked, ["openai"], code);
    }
    const { model } = await firstWho(models, async ({ provider }) => {
      if (provider === "openai") throw new AgentError("limit", "OpenAI API has no credit left.");
    });
    assert.equal(model.provider, "claude");
  });
});
