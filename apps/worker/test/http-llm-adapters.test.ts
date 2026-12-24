// The models behind an HTTP API, against fakes on this machine. No key here is real and nothing leaves it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import * as z from "zod/mini";
import registry from "../../../providers/registry.json" with { type: "json" };
import { AgentError } from "../src/agents/types.ts";
import { isSafeBaseUrl } from "../src/providers/adapters/http-llm.ts";
import { fitSchema } from "../src/providers/adapters/llm-schema.ts";
import { adapterFor, getProvider, listProviders, loadAdapter, verifyAdapterContract } from "../src/providers/registry.ts";
import { type Adapter, type ModelAsk, type ProviderEntry, RegistrySchema } from "../src/providers/types.ts";

// A slash, a plus and a quote travel differently in an address, in base64 and in JSON.
const SECRET = 'made-up/key+"0123456789';
const FORMS = [SECRET, encodeURIComponent(SECRET), encodeURIComponent(SECRET).toLowerCase(), Buffer.from(SECRET).toString("base64"), Buffer.from(SECRET).toString("base64url"), JSON.stringify(SECRET).slice(1, -1)];
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

type Heard = { method: string; url: string; headers: IncomingHttpHeaders; body: any };
type Play = (response: ServerResponse, heard: Heard) => unknown;
const heard: Heard[] = [];
let play: Play = () => assert.fail("Nobody said what to answer.");
beforeEach(() => void (heard.length = 0));

async function serve(answer: (heard: Heard, response: ServerResponse) => unknown): Promise<string> {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    answer({ method: request.method ?? "", url: request.url ?? "", headers: request.headers, body: body && JSON.parse(body) }, response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const address = await serve((one, response) => {
  heard.push(one);
  play(response, one);
});
const strangers: Heard[] = [];
const elsewhere = await serve((one, response) => {
  strangers.push(one);
  response.end("{}");
});

const folder = await mkdtemp(join(tmpdir(), "alm-http-llm-"));
after(() => rm(folder, { recursive: true, force: true }));
const picture = join(folder, "frame.jpg");
await writeFile(picture, Buffer.from(PNG, "base64"));

const json = (status: number, body: unknown, headers = {}): Play => (response) => response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
const sse = (...events: unknown[]): string => events.map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join("");
const stream = (text: string): Play => (response) => response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" }).end(text);

const entryOf = (id: string): ProviderEntry => getProvider(id) ?? assert.fail(`There is no ${id}.`);
/** The entry as it is in the registry, at the fake's address. */
const at = (id: string, baseUrl = `${address}/v1`): ProviderEntry => ({ ...entryOf(id), http: { ...entryOf(id).http, baseUrl } });
const load = (entry: ProviderEntry, secret: string | undefined = SECRET): Promise<Adapter> => loadAdapter(entry, entry.auth.kind === "none" ? {} : { secret });
const ask = (more: Partial<ModelAsk> = {}): ModelAsk => ({ model: { model: "a-model", effort: "low" }, role: "You write films.", prompt: "A toaster.", ...more });
const never = new AbortController().signal;
const run = async (entry: ProviderEntry, more: Partial<ModelAsk> = {}, signal = never): Promise<string> => {
  const { models } = await load(entry);
  return (models ?? assert.fail("It can't write.")).run(ask(more), { folder, signal });
};
const failure = async (work: Promise<unknown>): Promise<AgentError> => {
  const error = await work.then(() => assert.fail("It worked."), (one: unknown) => one);
  assert.ok(error instanceof AgentError, inspect(error));
  assertNoKey(error);
  return error;
};
function assertNoKey(what: unknown): void {
  const text = inspect(what, { depth: null, showHidden: true });
  for (const form of FORMS) assert.ok(!text.toLowerCase().includes(form.toLowerCase()), "The key is in there.");
}

const shape = z.object({ title: z.string().check(z.minLength(3)), mood: z.literal("calm"), beats: z.array(z.int()).check(z.minLength(2)) });
const { $schema: _, ...schema } = z.toJSONSchema(shape);
const loose = z.toJSONSchema(z.object({ title: z.string(), note: z.optional(z.string()) }));
const open = z.toJSONSchema(z.object({ names: z.record(z.string(), z.string()) }));

type Kind = {
  id: string;
  path: string;
  probe: string;
  /** Where the key has to be, and nowhere else. */
  key: Record<string, string>;
  say: (...texts: string[]) => string;
  cutOff: string;
  long: string;
  refused: string;
  late: [wrong: unknown, trouble: string][];
  image: unknown;
  imageOf: (body: any) => unknown;
  schemaOf: (body: any) => any;
  roleOf: (body: any) => unknown;
};
const openAi = (id: string, key: Record<string, string>, probe = "/v1/models"): Kind => {
  const piece = (content: string, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta: { content }, finish_reason }] });
  return {
    id, key, probe,
    path: "/v1/chat/completions",
    say: (...texts) => `: keep waiting\n\n${sse({ choices: [{ delta: { role: "assistant", content: "" }, finish_reason: null }] }, ...texts.map((text) => piece(text)), piece("", "stop"), { choices: [], usage: {} }, "[DONE]")}`,
    cutOff: sse(piece("Half")),
    long: sse(piece("Half", "length")),
    refused: sse({ choices: [{ delta: { refusal: "No." }, finish_reason: null }] }),
    late: [[{ error: { code: 429, message: "Slow down." } }, "limit"], [{ error: { type: "authentication_error" } }, "signIn"], [{ error: { message: SECRET } }, "broken"]],
    image: { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
    imageOf: (body) => body.messages.at(-1).content[0],
    schemaOf: (body) => body.response_format?.json_schema?.schema,
    roleOf: (body) => body.messages[0].content,
  };
};
const claude = (text: string) => ({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text } });
const gemini = (text: string, finishReason?: string) => ({ candidates: [{ content: { role: "model", parts: [{ text }] }, ...(finishReason && { finishReason }) }] });
const KINDS: Kind[] = [
  openAi("openai", { authorization: `Bearer ${SECRET}` }),
  openAi("xai", { authorization: `Bearer ${SECRET}` }),
  openAi("openrouter", { authorization: `Bearer ${SECRET}` }, "/v1/key"),
  openAi("ollama", {}),
  openAi("lmstudio", {}),
  {
    id: "anthropic", path: "/v1/messages", probe: "/v1/models", key: { "x-api-key": SECRET },
    say: (...texts) => `event: message_start\n${sse(
      { type: "message_start", message: {} }, { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }, { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hmm." } },
      { type: "ping" }, ...texts.map(claude), { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} }, { type: "message_stop" })}`,
    cutOff: sse(claude("Half")),
    long: sse(claude("Half"), { type: "message_delta", delta: { stop_reason: "max_tokens" } }),
    refused: sse(claude("Half"), { type: "message_delta", delta: { stop_reason: "refusal" } }),
    late: [[{ type: "error", error: { type: "rate_limit_error" } }, "limit"], [{ type: "error", error: { type: "overloaded_error", message: SECRET } }, "broken"], [{ type: "error" }, "broken"]],
    image: { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
    imageOf: (body) => body.messages[0].content[0],
    schemaOf: (body) => body.output_config.format?.schema,
    roleOf: (body) => body.system,
  },
  {
    id: "gemini-api", path: "/v1/models/a-model:streamGenerateContent?alt=sse", probe: "/v1/models", key: { "x-goog-api-key": SECRET },
    say: (...texts) => sse({ candidates: [{ content: { parts: [{ text: "Hmm.", thought: true }] } }] }, ...texts.map((text, index) => gemini(text, index === texts.length - 1 ? "STOP" : undefined))),
    cutOff: sse(gemini("Half")),
    long: sse(gemini("Half", "MAX_TOKENS")),
    refused: sse({ promptFeedback: { blockReason: "SAFETY" } }),
    late: [[{ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, "limit"], [{ error: { status: "UNAUTHENTICATED" } }, "signIn"], [{ error: { code: 503, message: SECRET } }, "broken"]],
    image: { inlineData: { mimeType: "image/png", data: PNG } },
    imageOf: (body) => body.contents[0].parts[0],
    schemaOf: (body) => body.generationConfig.responseJsonSchema,
    roleOf: (body) => body.systemInstruction.parts[0].text,
  },
];

for (const kind of KINDS) {
  const { id } = kind;
  const entry = at(id);
  const needsKey = entry.auth.kind === "apiKey";

  describe(`${id} over HTTP`, () => {
    it("keeps every promise", async () => {
      play = (response, one) => (one.method === "GET" ? json(200, { data: [] }) : json(422, { error: { message: `Not with ${JSON.stringify(one.headers)}.` } }))(response, one);
      const spent = (): number => heard.filter(({ method }) => method === "POST").length;
      assert.deepEqual(await verifyAdapterContract(entry, await load(entry), { spent, brokenAsk: ask(), ...(needsKey && { secret: SECRET }) }), []);
      assert.equal(spent(), 1);
    });

    it("streams plain words, and sends the key only where it belongs", async () => {
      play = stream(kind.say("Toast", " is ", "héroïque 🍞."));
      const parts: string[] = [];
      assert.equal(await run(entry, { onText: (soFar) => parts.push(soFar) }), "Toast is héroïque 🍞.");
      assert.deepEqual(parts, ["Toast", "Toast is ", "Toast is héroïque 🍞."]);
      const [one] = heard;
      assert.ok(one);
      assert.deepEqual([one.method, one.url, kind.roleOf(one.body)], ["POST", kind.path, "You write films."]);
      const keys = Object.fromEntries(Object.entries(one.headers).filter(([name]) => ["authorization", "x-api-key", "x-goog-api-key"].includes(name)));
      assert.deepEqual(keys, kind.key);
      assertNoKey([one.url, one.body]);
      if (id === "anthropic") assert.equal(one.headers["anthropic-version"], "2023-06-01");
    });

    it("reads an answer that arrives a few bytes at a time, with other line ends", async () => {
      const bytes = Buffer.from(kind.say("Toast ", "🍞").replaceAll("\n", "\r\n"));
      play = async (response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        for (let from = 0; from < bytes.length; from += 7) {
          response.write(bytes.subarray(from, from + 7));
          await new Promise(setImmediate);
        }
        response.end();
      };
      assert.equal(await run(entry), "Toast 🍞");
    });

    it("answers in a shape", async () => {
      const answer = { title: "Toast", mood: "calm", beats: [1, 2] };
      play = stream(kind.say("```json\n", JSON.stringify(answer).slice(0, 9), JSON.stringify(answer).slice(9), "\n```"));
      assert.equal(await run(entry, { schema }), JSON.stringify(answer));
      const sent = kind.schemaOf(heard[0]?.body);
      assert.deepEqual([sent.required, sent.additionalProperties, sent.properties.mood], [["title", "mood", "beats"], false, { type: "string", enum: ["calm"] }]);
      play = stream(kind.say("I would rather not."));
      assert.match((await failure(run(entry, { schema }))).message, /isn't JSON/);
    });

    it("shows pictures, or says that it can't", async () => {
      play = stream(kind.say("A toaster."));
      if (!entry.capabilities.includes("images")) {
        assert.match((await failure(run(entry, { images: [picture] }))).message, /can't be shown pictures/);
        assert.equal(heard.length, 0);
        return;
      }
      await run(entry, { images: [picture] });
      assert.deepEqual(kind.imageOf(heard[0]?.body), kind.image);
      for (const images of [[join(folder, "gone.png")], [fileURLToPath(import.meta.url)]]) assert.match((await failure(run(entry, { images }))).message, /can't be opened/);
      assert.equal(heard.length, 1);
    });

    it("says that it can't use tools, before anything is sent", async () => {
      assert.match((await failure(run(entry, { tools: "http://127.0.0.1:1/mcp" }))).message, /can't use ALM's tools/);
      assert.equal(heard.length, 0);
      assert.equal((await load(entry)).models?.accepts.includes("tools"), false);
    });

    it("probes for nothing", async () => {
      const probe = async (signal = never) => {
        const standing = await (await load(entry)).probe(signal);
        assertNoKey(standing);
        return standing;
      };
      play = json(200, { data: [] });
      assert.deepEqual([(await probe()).state, heard.map(({ method, url }) => `${method} ${url}`)], ["ready", [`GET ${kind.probe}`]]);
      play = json(401, { error: `No, ${SECRET}.` });
      assert.equal((await probe()).state, "signIn");
      play = json(429, {}, { "retry-after": "60" });
      const limited = await probe();
      assert.deepEqual([limited.state, limited.until !== null], ["limit", true]);
      play = json(500, { error: SECRET });
      assert.equal((await probe()).state, "broken");
      const stop = AbortSignal.abort(new Error("The worker stops."));
      await assert.rejects(probe(stop), /The worker stops/);
      const gone = await (await load(at(id, "http://127.0.0.1:1/v1"))).probe(never);
      assert.deepEqual([gone.state, /can't be reached/.test(gone.says)], ["broken", true]);
    });

    it("says what went wrong, never with the key, and never asks twice", async () => {
      const said = { error: { message: needsKey ? FORMS.join(" and ") : "No." } };
      for (const [status, trouble] of [[400, "broken"], [401, "signIn"], [402, "limit"], [403, "signIn"], [404, "broken"], [408, "slow"], [429, "limit"], [500, "broken"], [503, "broken"], [529, "broken"]] as const) {
        play = json(status, said);
        const error = await failure(run(entry));
        assert.equal(error.trouble, trouble, String(status));
        if (needsKey) assert.match(String(error.cause), /…/);
      }
      assert.equal(heard.length, 10);
      for (const [wrong, trouble] of kind.late) {
        play = stream(needsKey ? sse(wrong) : sse(wrong).replaceAll(JSON.stringify(SECRET), '"No."'));
        assert.equal((await failure(run(entry))).trouble, trouble);
      }
    });

    it("says when a limit ends, if the provider did in seconds", async () => {
      play = json(429, {}, { "retry-after": "120" });
      const { until } = await failure(run(entry));
      assert.ok(until && Math.abs(until.getTime() - Date.now() - 120_000) < 5000);
      for (const strange of ["soon", "99999999999999999999", "-5"]) {
        play = json(429, {}, { "retry-after": strange });
        assert.equal((await failure(run(entry))).until, undefined);
      }
    });

    it("never passes half an answer on as a whole one", async () => {
      for (const [text, says] of [[kind.cutOff, /before it finished/], [kind.long, /ran out of room/], [kind.refused, /doesn't want to/], [sse("{oops"), /can't read/], ["", /before it finished/]] as const) {
        play = stream(text);
        assert.match((await failure(run(entry))).message, says);
      }
      play = (response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(kind.cutOff, () => setTimeout(() => response.destroy(), 20));
      };
      assert.equal((await failure(run(entry))).trouble, "broken");
    });

    it("stops an answer without an end", async () => {
      const much = Buffer.alloc(1_000_000, "a");
      play = async (response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        while (!response.destroyed) {
          response.write(much);
          await new Promise(setImmediate);
        }
      };
      assert.match((await failure(run(entry))).message, /far too much/);
    });

    it("is slow when time runs out, and passes on why it was stopped", async () => {
      for (const start of [() => undefined, (response: ServerResponse) => void response.writeHead(200, { "content-type": "text/event-stream" }).write(kind.cutOff)]) {
        play = start;
        assert.equal((await failure(run(entry, {}, AbortSignal.timeout(60)))).trouble, "slow");
        const stop = new AbortController();
        const why = new Error("The director changed their mind.");
        setTimeout(() => stop.abort(why), 60);
        await assert.rejects(run(entry, {}, stop.signal), (error) => error === why);
      }
      const before = heard.length;
      await assert.rejects(run(entry, {}, AbortSignal.abort(new Error("Too late."))), /Too late/);
      assert.equal(heard.length, before);
    });

    it("follows no redirect, with a key or without", async () => {
      for (const status of [301, 302, 303, 307, 308]) {
        play = (response) => response.writeHead(status, { location: `${elsewhere}/v1` }).end();
        assert.equal((await failure(run(entry))).trouble, "broken");
        assert.equal((await (await load(entry)).probe(never)).state, "broken");
      }
      assert.deepEqual(strangers, []);
    });

    if (needsKey) {
      it("sends nothing without a key, or with one that isn't one", async () => {
        for (const secret of ["", `${SECRET}\n`, `${SECRET}\r\nx-more: 1`, `${SECRET}é`, `${SECRET} `]) {
          const { models, probe } = await load(entry, secret);
          const error = await failure(models?.run(ask(), { folder, signal: never }) ?? assert.fail());
          const standing = await probe(never);
          assertNoKey(standing);
          assert.deepEqual([error.trouble, standing.state], ["signIn", "signIn"]);
        }
        assert.equal(heard.length, 0);
      });
    } else {
      it("is given no key, even when there is one", async () => {
        play = stream(kind.say("Toast."));
        await (await loadAdapter(entry, { secret: SECRET })).models?.run(ask(), { folder, signal: never });
        assertNoKey(heard);
      });
    }
  });
}

describe("somebody else who speaks like OpenAI", () => {
  it("is one entry, and no code", async () => {
    const deepseek = {
      id: "deepseek", label: "DeepSeek", category: "llm", adapter: "openai-compatible", auth: { kind: "apiKey", slot: "deepseek" }, capabilities: ["text", "json"], locality: "outside",
      billing: { kind: "metered", unit: "usd" }, limits: { concurrent: 2 }, http: { baseUrl: "https://api.deepseek.com", dialect: { json: "json_object", maxTokens: 8000 } }, enabledByDefault: false,
    };
    const { providers } = RegistrySchema.parse({ ...registry, providers: [...registry.providers, deepseek] });
    const entry = providers.at(-1) ?? assert.fail();
    play = stream(openAi("", {}).say('{"title":"Toast"}'));
    assert.equal(await run({ ...entry, http: { ...entry.http, baseUrl: address } }, { schema }), '{"title":"Toast"}');
    const [one] = heard;
    assert.equal(one?.url, "/chat/completions");
    assert.deepEqual([one.body.response_format, one.body.max_tokens], [{ type: "json_object" }, 8000]);
    assert.match(one.body.messages[1].content, /fit this JSON Schema:\n\{.*"minLength":3/);
  });

  it("can't misspell its dialect", async () => {
    for (const dialect of [{ maxTokenField: "max_tokens" }, { probePath: "/models?key=1" }, { probePath: "/../admin" }, { json: "xml" }]) {
      await assert.rejects(load({ ...at("xai"), http: { baseUrl: address, dialect } }));
    }
  });

  it("may answer all at once", async () => {
    play = json(200, { choices: [{ message: { role: "assistant", content: "Toast." }, finish_reason: "stop" }] });
    const parts: string[] = [];
    assert.equal(await run(at("ollama"), { onText: (soFar) => parts.push(soFar) }), "Toast.");
    assert.deepEqual(parts, ["Toast."]);
    // OpenRouter does this when whoever it passed the question on to fails.
    play = json(200, { error: { code: 502, message: SECRET } });
    assert.match((await failure(run(at("openrouter")))).message, /answered 502/);
    play = (response) => response.writeHead(200, { "content-type": "text/html" }).end("<h1>Sign in to the hotel</h1>");
    assert.match((await failure(run(at("openai")))).message, /can't read/);
  });

  it("caps what an answer can cost, and only that", async () => {
    play = stream(openAi("", {}).say("Toast."));
    await run(at("openai"));
    await run(at("ollama"), { role: " " });
    const [paid, free] = heard.map(({ body }) => body);
    assert.deepEqual([paid.max_completion_tokens, paid.reasoning_effort, paid.store], [32_000, "low", false]);
    assert.deepEqual(free, { model: "a-model", stream: true, messages: [{ role: "user", content: "A toaster." }] });
  });

  it("is held to a schema only when strict mode would take it", async () => {
    play = stream(openAi("", {}).say("{}"));
    for (const one of [schema, loose, open]) await run(at("openai"), { schema: one });
    assert.deepEqual(heard.map(({ body }) => body.response_format.json_schema.strict), [true, false, false]);
    assert.deepEqual(heard[1]?.body.response_format.json_schema.schema, JSON.parse(JSON.stringify(loose)));
  });
});

describe("a schema", () => {
  it("keeps its limits as words where Claude's API doesn't know them", async () => {
    play = stream(sse(claude("{}"), { type: "message_delta", delta: { stop_reason: "end_turn" } }));
    await run(at("anthropic"), { schema });
    assert.deepEqual(heard[0]?.body.output_config, {
      effort: "low",
      format: { type: "json_schema", schema: {
        type: "object", required: ["title", "mood", "beats"], additionalProperties: false,
        properties: { title: { type: "string", description: "(minLength: 3)" }, mood: { type: "string", enum: ["calm"] }, beats: { type: "array", items: { type: "integer" }, description: "(minItems: 2)" } },
      } },
    });
    assert.equal(heard[0]?.body.tool_choice, undefined);
  });

  it("goes in the prompt when its shape can't be said", async () => {
    play = stream(sse(claude("{}"), { type: "message_delta", delta: { stop_reason: "end_turn" } }));
    await run(at("anthropic"), { schema: open });
    assert.equal(heard[0]?.body.output_config.format, undefined);
    assert.match(heard[0]?.body.messages[0].content[0].text, /fit this JSON Schema/);
  });

  it("is never confused by a field that is called like a keyword", () => {
    const keywords = new Set(["type", "properties", "anyOf"]);
    const text = { type: "string" };
    assert.deepEqual(fitSchema({ type: "object", properties: { pattern: text, const: text, oneOf: { oneOf: [text] } } }, { keywords }), { type: "object", properties: { pattern: text, const: text, oneOf: { anyOf: [text] } } });
  });
});

describe("Gemini's address", () => {
  it("never has the key in it, and can't be led anywhere else by a model's name", async () => {
    play = json(200, {});
    for (const model of ["../../files", "a?key=1", "a/b", "", "..", "a#b"]) assert.match((await failure(run(at("gemini-api"), { model: { model, effort: "low" } }))).message, /no model with that name/);
    assert.equal(heard.length, 0);
  });
  it("answers a wrong key with a 400, as xAI does", async () => {
    for (const [id, message] of [["gemini-api", "API key not valid. Please pass a valid API key."], ["xai", "Incorrect API key provided."]] as const) {
      play = json(400, { error: { message } });
      assert.equal((await failure(run(at(id)))).trouble, "signIn");
      assert.equal((await (await load(at(id))).probe(never)).state, "signIn");
    }
  });
});

describe("where a key may go", () => {
  it("is anywhere over https, and only this machine over http", async () => {
    for (const good of ["https://api.example.com/v1", "http://127.0.0.1:1234/v1", "http://localhost:1234", "http://[::1]:1234/v1"]) assert.ok(isSafeBaseUrl(good), good);
    for (const bad of ["http://api.example.com/v1", "http://127.0.0.1.example.com/v1", "http://192.168.0.2/v1", "https://me:key@example.com/v1", "https://example.com/v1?key=1", "https://example.com/v1#key", "https://example.com/v1?", "https://example.com/v1/", "ftp://localhost/v1", "nowhere", ""]) {
      assert.ok(!isSafeBaseUrl(bad), bad);
      for (const id of ["openai", "anthropic", "gemini-api"]) await assert.rejects(load(at(id, bad)), /won't send anything/);
    }
  });
});

it("leaves every API switched off, and gives a metered one no key", async () => {
  const apis = listProviders().filter(({ category, http }) => category === "llm" && http);
  assert.deepEqual(apis.map(({ id, enabledByDefault }) => [id, enabledByDefault]), ["openai", "anthropic", "gemini-api", "openrouter", "xai", "ollama", "lmstudio"].map((id) => [id, false]));
  for (const { id, billing } of apis) if (billing.kind === "metered") assert.equal((await (await adapterFor(id)).probe(never)).state, "signIn");
});

it("is still there after a bundler was here", async () => {
  const engines = fileURLToPath(new URL("../../../engines/package.json", import.meta.url));
  const { build } = createRequire(engines)("esbuild") as { build: (options: object) => Promise<{ metafile: { inputs: object } }> };
  const outfile = join(folder, "registry.mjs");
  const { metafile } = await build({ entryPoints: [fileURLToPath(new URL("../src/providers/registry.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", outfile, metafile: true, logLevel: "error" });
  for (const name of ["openai-compatible", "anthropic-http", "gemini-http"]) assert.ok(Object.keys(metafile.inputs).some((path) => path.endsWith(`adapters/${name}.ts`)), name);
  // On its own, in a program that has none of the source.
  const program = `
    const { getProvider, loadAdapter } = await import(${JSON.stringify(pathToFileURL(outfile).href)});
    for (const id of ["openai", "ollama", "anthropic", "gemini-api"]) console.log((await loadAdapter(getProvider(id), {})).id);`;
  assert.deepEqual(execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" }).trim().split("\n"), ["openai", "ollama", "anthropic", "gemini-api"]);
  assert.ok((await readFile(outfile, "utf8")).includes("x-goog-api-key"));
});
