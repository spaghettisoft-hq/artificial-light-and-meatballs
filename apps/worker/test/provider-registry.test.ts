// The registry as it is, the rules that keep a wrong entry out, and the promises every adapter makes.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { isAbsolute, join } from "node:path";
import { after, describe, it } from "node:test";
import registry from "../../../providers/registry.json" with { type: "json" };
import { MODELS } from "../src/agents/models.ts";
import { AgentError } from "../src/agents/types.ts";
import { NotSent, type Order, type Provider } from "../src/providers/provider.ts";
import { type AdapterLoader, type Bench, getProvider, isFreeDrawingProvider, isLocalProvider, listProviders, loadAdapter, providersByCapability, providersByCategory, verifyAdapterContract } from "../src/providers/registry.ts";
import { type Adapter, type ModelAsk, type ProviderEntry, RegistrySchema, type Standing } from "../src/providers/types.ts";

const ids = (entries: readonly ProviderEntry[]): string[] => entries.map(({ id }) => id);
const entryOf = (id: string): ProviderEntry => getProvider(id) ?? assert.fail(`There is no ${id}.`);

describe("the registry", () => {
  it("has everybody once, in the category they belong to", () => {
    assert.deepEqual(ids(providersByCategory("llm")), ["codex", "claude", "google", "openai", "anthropic", "gemini-api", "openrouter", "xai", "ollama", "lmstudio"]);
    assert.deepEqual(ids(providersByCategory("media")), ["higgsfield", "fal", "kie"]);
    assert.deepEqual(ids(providersByCategory("voice")), ["elevenlabs"]);
    assert.equal(new Set(ids(listProviders())).size, listProviders().length);
    assert.equal(getProvider("nobody"), undefined);
  });

  it("has everybody switched on who has a key, a cap and a price that were tried", () => {
    // Kie AI waits until somebody has tried it with a real key: its prices, its field names and how files get there.
    assert.deepEqual(ids(listProviders().filter(({ enabledByDefault }) => !enabledByDefault)), ["kie"]);
    for (const { id, billing, auth, models } of listProviders()) {
      if (billing.kind !== "metered") continue;
      assert.ok(auth.slot, id);
      for (const model of Object.values(models ?? {})) assert.ok(billing.prices?.[model], `${id} has no price for ${model}`);
    }
    assert.deepEqual([entryOf("codex").models?.writer, entryOf("codex").models?.draw], [MODELS.writerCodex.model, MODELS.drawing.model]);
    assert.equal(entryOf("claude").models?.writer, MODELS.writerClaude.model);
    assert.deepEqual([entryOf("google").models?.writer, entryOf("google").models?.draw], [MODELS.writerGemini.model, MODELS.drawingGemini.model]);
  });

  it("finds providers by what they can do", () => {
    assert.deepEqual(ids(providersByCapability("draw")), ["codex", "google", "higgsfield", "fal", "kie"]);
    assert.deepEqual(ids(providersByCapability("video")), ["higgsfield", "fal", "kie"]);
    assert.deepEqual(ids(providersByCapability("tts")), ["higgsfield", "elevenlabs"]);
  });

  it("shows pictures only to models that can look at them", () => {
    assert.deepEqual(ids(providersByCapability("images")), ["codex", "claude", "openai", "anthropic", "gemini-api", "openrouter", "xai", "ollama", "lmstudio"]);
  });

  it("gives ALM's tools only to who can use them, which no API can yet", () => {
    assert.deepEqual(ids(providersByCapability("tools")), ["codex", "claude", "google"]);
  });

  it("calls ChatGPT and Gemini free to draw with, as `check_free` in crates/core/src/drawing.rs does", () => {
    assert.deepEqual([...ids(listProviders()), "nobody"].filter(isFreeDrawingProvider), ["codex", "google"]);
  });

  it("calls only what stays on this machine local", () => {
    assert.deepEqual([...ids(listProviders()), "nobody"].filter(isLocalProvider), ["ollama", "lmstudio"]);
  });

  it("counts dollars and credits apart", () => {
    const counted = (unit: string): string[] => ids(listProviders().filter(({ billing }) => billing.unit === unit));
    assert.deepEqual(counted("credits"), ["higgsfield", "kie", "elevenlabs"]);
    assert.deepEqual(counted("usd"), ["openai", "anthropic", "gemini-api", "openrouter", "xai", "fal"]);
  });
});

describe("a wrong entry", () => {
  const wrong: [string, string, object, RegExp][] = [
    ["a field nobody knows", "codex", { colour: "red" }, /colour/],
    ["an adapter that isn't in the list", "openai", { adapter: "openai-compatable" }, /isn't in the list/],
    ["an adapter outside its folder", "openai", { adapter: "../provider" }, /Invalid/],
    ["an unknown unit", "fal", { billing: { kind: "quoted", unit: "euros" } }, /Invalid/],
    ["a price in nothing", "fal", { billing: { kind: "quoted", unit: "none" } }, /can't be counted in none/],
    ["a subscription in dollars", "claude", { billing: { kind: "subscription", unit: "usd" } }, /can't be counted in usd/],
    ["pictures without a quote", "openai", { capabilities: ["text", "draw"] }, /have to be quoted/],
    ["an unknown capability", "fal", { capabilities: ["draw", "smell"] }, /Invalid/],
    ["tools without text", "fal", { capabilities: ["draw", "tools"] }, /needs text too/],
    ["a writer who can't write", "codex", { capabilities: ["draw"] }, /has to do text/],
    ["a voice without one", "elevenlabs", { capabilities: ["draw"], models: {} }, /has to do tts or stt/],
    ["a model for something it doesn't do", "fal", { capabilities: ["draw"] }, /makes none/],
    ["a writer without text", "fal", { models: { writer: "m" } }, /model to write with/],
    ["an editor without text", "fal", { models: { editor: "m" } }, /model to write with/],
    ["a fast model without text", "fal", { models: { fast: "m" } }, /model to write with/],
    ["something paid by use without prices", "openai", { billing: { kind: "metered", unit: "usd" } }, /needs prices/],
    ["a subscription with prices", "claude", { billing: { kind: "subscription", unit: "none", prices: {} } }, /nothing else has any/],
    ["a model nobody has a price for", "xai", { models: { writer: "grok-next" } }, /model without a price/],
    ["a price of nothing", "xai", { billing: { kind: "metered", unit: "usd", prices: { "grok-4.7": { input: 0, output: 6 } } } }, /Invalid/],
    ["a key without a place", "openai", { auth: { kind: "apiKey" } }, /needs a slot/],
    ["a key without an address", "openai", { http: undefined }, /needs an address/],
    ["an address that isn't one", "openai", { http: { baseUrl: "api.openai.com" } }, /Invalid/],
    ["an address with a sign-in", "openai", { http: { baseUrl: "https://me:key@example.com/v1" } }, /sign-in/],
    ["an address without https", "openai", { http: { baseUrl: "http://example.com/v1" } }, /needs https/],
    ["a cloud that says it is local", "ollama", { http: { baseUrl: "https://example.com/v1" } }, /Only an address on this machine/],
    ["a name that only starts like this machine", "ollama", { http: { baseUrl: "http://127.0.0.1.example.com/v1" } }, /Only an address on this machine/],
    ["a file that says it is local", "ollama", { http: { baseUrl: "file://127.0.0.1/v1" } }, /needs http or https/],
    ["a file on localhost", "ollama", { http: { baseUrl: "file://localhost/v1" } }, /needs http or https/],
    ["a socket that says it is local", "ollama", { http: { baseUrl: "ws://localhost:11434/v1" } }, /needs http or https/],
    ["a tool that says it is local", "claude", { locality: "loopback" }, /Only an address on this machine/],
    ["something local that says it is outside", "ollama", { locality: "outside" }, /isn't outside/],
    ["a second entry with the same id", "openai", { id: "xai" }, /xai is there twice/],
    ["two keys in one place", "openai", { auth: { kind: "apiKey", slot: "xai" } }, /keep their key in xai/],
  ];
  for (const [what, id, change, says] of wrong) {
    it(`is refused: ${what}`, () => {
      const providers = registry.providers.map((entry) => (entry.id === id ? { ...entry, ...change } : entry));
      const read = RegistrySchema.safeParse({ ...registry, providers });
      assert.match(read.error?.issues.map(({ message, code, ...more }) => `${code === "custom" ? "" : "Invalid "}${message} ${JSON.stringify(more)}`).join("\n") ?? "It was let in.", says);
    });
  }
});

const SECRET = "made-up/key+0123456789";

/** A provider on this machine that repeats the key in what it refuses, and counts what costs something. */
let spent = 0;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  const answer = (status: number, json: object): void => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
  if (request.method === "GET") return answer(200, { ok: true });
  if (body.includes("[refuse]")) return answer(422, { error: `Not with ${request.headers.authorization}.` });
  spent += 1;
  if (body.includes("[lost]")) return void request.socket.destroy();
  answer(200, { id: "job-1" });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
after(() => void server.close());
const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const headers = { authorization: `Bearer ${SECRET}` };
const post = (text: string): Promise<Response> => fetch(address, { method: "POST", headers, body: text });

const order = (prompt: string): Order => ({ recipe: { provider: "x", model: "m", prompt, params: {}, referenceAssetIds: [] }, references: [] });
const brokenAsk: ModelAsk = { model: { model: "m", effort: "low" }, role: "", prompt: "[refuse]" };
const bench: Bench = { spent: () => spent, secret: SECRET, brokenAsk, orders: { refused: order("[refuse]"), lost: order("[lost]") } };

const ready: Standing = { state: "ready", says: "It works.", until: null, checkedAt: "2026-12-24T00:00:00Z" };
async function probe(): Promise<Standing> {
  await fetch(address, { headers });
  return ready;
}

const paid = (name: string, change: Partial<Provider> = {}): Provider => ({
  name,
  quote: () => Promise.resolve(100),
  async submit({ recipe }) {
    const response = await post(recipe.prompt);
    if (response.status === 422) throw new NotSent("It doesn't want to make that.");
    return ((await response.json()) as { id: string }).id;
  },
  poll: () => Promise.resolve({ state: "succeeded", chargedCenticredits: 100 }),
  fetch: () => Promise.reject(new Error("Nothing asks for the file here.")),
  cancel: () => Promise.resolve(false),
  ...change,
});
const fal = (change: Partial<Adapter> = {}, job: Partial<Provider> = {}): Adapter => ({ id: "fal", unit: "usd", probe, media: { ...paid("fal", job), makes: ["draw", "video"] }, ...change });

const accepts = (id: string) => (["json", "tools", "images"] as const).filter((one) => getProvider(id)?.capabilities.includes(one));
const writes = (id: string, change: Partial<Adapter> = {}): Adapter => ({
  id,
  unit: "usd",
  probe,
  models: {
    accepts: accepts(id),
    async run({ prompt }) {
      const response = await post(prompt);
      if (!response.ok) throw new AgentError("broken", "It stopped before it finished.");
      return response.text();
    },
  },
  ...change,
});

describe("an adapter that keeps its promises", () => {
  it("passes when it writes, on every API that costs money", async () => {
    for (const id of ["openai", "anthropic", "gemini-api", "openrouter", "xai"]) assert.deepEqual(await verifyAdapterContract(entryOf(id), writes(id), bench), []);
  });
  it("passes when it writes and draws on a subscription", async () => {
    const codex = writes("codex", { unit: "none", draw: () => Promise.resolve({ path: "", mime: "image/png", rights: "cleared", rightsNote: "" }) });
    assert.deepEqual(await verifyAdapterContract(entryOf("codex"), codex, bench), []);
  });
  it("passes when it makes pictures, clips and voices", async () => {
    assert.deepEqual(await verifyAdapterContract(entryOf("fal"), fal(), bench), []);
    const kie: Adapter = { id: "kie", unit: "credits", probe, media: { ...paid("kie"), makes: ["draw", "video"] } };
    assert.deepEqual(await verifyAdapterContract(entryOf("kie"), kie, bench), []);
    assert.deepEqual(await verifyAdapterContract(entryOf("elevenlabs"), { id: "elevenlabs", unit: "credits", probe, voice: { speech: paid("elevenlabs") } }, bench), []);
    const all = paid("higgsfield");
    const higgsfield: Adapter = { id: "higgsfield", unit: "credits", probe, media: { ...all, makes: ["draw", "video"] }, voice: { speech: all } };
    assert.deepEqual(await verifyAdapterContract(entryOf("higgsfield"), higgsfield, bench), []);
  });
});

describe("an adapter that breaks a promise", () => {
  const { cancel: _, ...noCancel } = paid("fal");
  const leak = (error: Error) => ({ submit: ({ recipe }: Order) => post(recipe.prompt).then(() => Promise.reject(error)) });
  const broken: [string, Adapter, RegExp][] = [
    ["a step of a paid job is missing", fal({ media: { ...noCancel, makes: ["draw", "video"] } as unknown as NonNullable<Adapter["media"]> }), /media has no cancel/],
    ["a whole part is missing", { id: "fal", unit: "usd", probe }, /says draw, and the adapter can't/],
    ["it does less than its entry says", fal({ media: { ...paid("fal"), makes: ["draw"] } }), /says video, and the adapter can't/],
    ["it does more than its entry says", fal({ voice: { speech: paid("fal") } }), /does tts, and its entry doesn't say so/],
    ["it counts in something else", fal({ unit: "credits" }), /counts in credits and its entry says usd/],
    ["its unit isn't one", fal({ unit: "euros" as Adapter["unit"] }), /counts in euros/],
    ["it goes by another name in approvals", fal({ media: { ...paid("fal-ai"), makes: ["draw", "video"] } }), /called fal-ai/],
    ["it draws for money without a quote", fal({ draw: () => Promise.reject(new Error("no")) }), /without a quote/],
    ["it transcribes for money without a quote", fal({ voice: { transcribe: () => Promise.resolve("") } }), /transcribes for money without a quote/],
    ["probe spends", fal({ probe: () => post("hello").then(() => ready) }), /probe spent something/],
    ["probe throws", fal({ probe: () => Promise.reject(new Error("no")) }), /probe threw/],
    ["probe says the key", fal({ probe: () => Promise.resolve({ ...ready, says: `${SECRET} works.` }) }), /What probe says has the key/],
    ["the key is in an error", fal({}, leak(new NotSent(`401 for ${SECRET}`))), /submit, when it is refused, has the key/],
    ["the key is in the cause of an error", fal({}, leak(new NotSent("No.", { cause: { headers } }))), /submit, when it is refused, has the key/],
    ["the key is in a link", fal({}, leak(new NotSent(`https://example.com/?key=${encodeURIComponent(SECRET)}`))), /has the key/],
    ["the key is in the log", fal({ probe: async () => (console.log(JSON.stringify(headers)), ready) }), /key is in the log/],
    ["a refusal isn't NotSent", fal({}, { submit: ({ recipe }) => post(recipe.prompt).then(() => Promise.reject(new Error("no"))) }), /has to throw NotSent/],
    ["a lost answer is NotSent", fal({}, { submit: ({ recipe }) => post(recipe.prompt).then(() => Promise.reject(new NotSent("no")), () => Promise.reject(new NotSent("no"))) }), /threw NotSent when the answer was lost/],
    ["a lost order is sent again", fal({}, { submit: ({ recipe }) => post(recipe.prompt).catch(() => post(recipe.prompt)).then(() => Promise.reject(new NotSent("no"))) }), /sent a lost order 2 times/],
    ["a refusal looks like a job", fal({}, { submit: ({ recipe }) => post(recipe.prompt).then(() => "job-1") }), /didn't fail/],
  ];
  for (const [what, adapter, says] of broken) {
    it(`is caught: ${what}`, async () => assert.match((await verifyAdapterContract(entryOf("fal"), adapter, bench)).join("\n"), says));
  }

  it("is caught: a model's error has the key in it", async () => {
    const run = async (): Promise<string> => { throw new AgentError("broken", "It stopped.", { cause: await (await post("[refuse]")).text() }); };
    assert.deepEqual(await verifyAdapterContract(entryOf("openai"), writes("openai", { models: { accepts: accepts("openai"), run } }), bench), ["The error from run has the key in it."]);
  });

  it("counts a lost order apart from what a refused one cost", async () => {
    const submit = ({ recipe }: Order): Promise<string> => post(recipe.prompt === "[refuse]" ? "charged" : recipe.prompt).then(() => Promise.reject(new NotSent("no")));
    assert.deepEqual(await verifyAdapterContract(entryOf("fal"), fal({}, { submit }), bench), ["The bench counts a refused order as spent."]);
  });

  it("doesn't pass on a bench that can't try it", async () => {
    const nothing: Bench = { spent: () => spent };
    assert.equal((await verifyAdapterContract(entryOf("openai"), writes("openai"), nothing)).length, 2);
    assert.equal((await verifyAdapterContract(entryOf("fal"), fal(), nothing)).length, 2);
    const early = fal({}, { submit: () => Promise.reject(new NotSent("no")) });
    assert.match((await verifyAdapterContract(entryOf("fal"), early, bench)).join("\n"), /never reached the provider/);
  });
});

it("gives a model a folder of its own, and clears it away", async () => {
  let folder = "";
  const run: NonNullable<Adapter["models"]>["run"] = async (_ask, limits) => {
    folder = limits.folder;
    await writeFile(join(folder, "alm.md"), "What a command line tool leaves behind.");
    throw new AgentError("broken", "It stopped.");
  };
  assert.deepEqual(await verifyAdapterContract(entryOf("claude"), writes("claude", { unit: "none", models: { accepts: ["json", "tools", "images"], run } }), bench), []);
  assert.ok(isAbsolute(folder));
  assert.equal(existsSync(folder), false);
});

it("lets providers share an adapter, and loads nothing that isn't in the map", async () => {
  const adapters = new Map<string, AdapterLoader>([["openai-compatible", () => Promise.resolve({ default: ({ id }, { secret }) => writes(`${id} ${secret}`) })]]);
  for (const id of ["xai", "openrouter"]) assert.equal((await loadAdapter(entryOf(id), { secret: "x" }, adapters)).id, `${id} x`);
  await assert.rejects(loadAdapter(entryOf("fal"), {}, adapters), /fal\.ai has no adapter yet/);
  await assert.rejects(loadAdapter({ ...entryOf("xai"), adapter: "nobody" }, {}), /Grok has no adapter yet/);
  for (const adapter of ["../provider", "file:///etc/hosts", "constructor", "__proto__"]) await assert.rejects(loadAdapter({ ...entryOf("xai"), adapter }, {}, adapters), /has no adapter yet/);
});
