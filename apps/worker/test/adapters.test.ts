// The providers behind their adapters. Fakes play every tool, so nothing here costs anything.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it, mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import registry from "../../../providers/registry.json" with { type: "json" };
import { type DataOf, newId } from "../../web/src/protocol/index.ts";
import { VENDORS } from "../../web/src/protocol/settings.ts";
import { askWords } from "../src/agents/ask.ts";
import { drawFrame } from "../src/agents/draw.ts";
import { HOUSE, MODELS, play, withStandIns } from "../src/agents/models.ts";
import { openSession, TurnByTurn } from "../src/agents/session.ts";
import { known, note } from "../src/agents/standing.ts";
import { AgentError, type Model, Overtaken } from "../src/agents/types.ts";
import { readConfig } from "../src/config.ts";
import { Stacks } from "../src/crew/stacks.ts";
import { Http } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";
import { pitch } from "../src/jobs/pitch.ts";
import { connect } from "../src/providers/index.ts";
import { fromVendor, providerIn, signed, toVendor } from "../src/providers/legacy.ts";
import { NotSent, type Order } from "../src/providers/provider.ts";
import { adapterFor, getProvider, hasCapability, loadAdapter, verifyAdapterContract } from "../src/providers/registry.ts";
import type { ModelRunner, ProviderEntry } from "../src/providers/types.ts";
import { SpliceyDesk } from "../src/splicey/desk.ts";
import { Splicey } from "../src/splicey/splicey.ts";
import { reportStandings } from "../src/standing-report.ts";
import { writersFor } from "../src/writers/cast.ts";
import { fakeAgents, type ToolName } from "./fake-agents.ts";
import { signedFor, until } from "./fake-api.ts";
import "./quiet.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-adapters-"));
after(() => rm(folder, { recursive: true, force: true }));
const agents = await fakeAgents(folder);
const never = new AbortController().signal;
const notOnWindows = process.platform === "win32" && "Windows can't run the scripts that stand in for the tools.";

const entryOf = (id: string): ProviderEntry => getProvider(id) ?? assert.fail(`There is no ${id}.`);
const modelOf = (provider: string): Model => ({ provider, model: "a-model", effort: "low" });
const order = (prompt: string): Order => ({ recipe: { provider: "x", model: "kling4_0", prompt, params: {}, referenceAssetIds: [] }, references: [] });
const failure = async (work: Promise<unknown>): Promise<unknown> => work.then(() => assert.fail("It worked."), (error: unknown) => error);
const TOOLS: [id: string, tool: ToolName, name: string][] = [["claude", "claude", "Claude"], ["codex", "codex", "Codex"], ["google", "agy", "Antigravity"]];
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const ROOM = { ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: 5, resetsAt: null }, secondary: null } };

describe("the names the API uses", () => {
  it("go there and back without a loss, and no two share one", () => {
    assert.deepEqual(VENDORS.map((vendor) => [vendor, fromVendor(vendor)]), [["anthropic", "claude"], ["openai", "codex"], ["google", "google"]]);
    for (const name of ["nobody", "", "constructor", "__proto__"]) assert.equal(fromVendor(name), undefined);
    // `openai` and `anthropic` are other providers in the registry, and those cost money. So they have another name there.
    const other = new Map([["claude", "anthropic"], ["codex", "openai"], ["anthropic", "anthropic-api"], ["openai", "openai-api"]]);
    for (const { id } of registry.providers) {
      assert.equal(toVendor(id), other.get(id) ?? id);
      assert.equal(fromVendor(toVendor(id)), id);
    }
    assert.equal(new Set(registry.providers.map(({ id }) => toVendor(id))).size, registry.providers.length);
  });

  it("mean the subscription, whichever way a model is named", () => {
    assert.equal(providerIn({ vendor: "openai", model: "m", effort: "low" }), "codex");
    assert.equal(providerIn({ provider: "openai", model: "m", effort: "low" }), "openai");
    assert.deepEqual(signed({ provider: "claude", model: "m", effort: "low" }), { vendor: "anthropic", model: "m" });
    assert.deepEqual(signed({ provider: "openai", model: "m", effort: "low" }), { vendor: "openai-api", model: "m" });
    // Whoever writes the id of a subscription means that one.
    assert.equal(providerIn({ vendor: "codex", model: "m", effort: "low" }), "codex");
    for (const vendor of ["nobody", "constructor"]) assert.throws(() => providerIn({ vendor, model: "m", effort: "low" } as unknown as Model), new RegExp(`API's name ${vendor}`));
  });

  it("are in a report, and an API is never taken for a subscription", async () => {
    const heard: { models: { vendor: string; state: string }[]; chatgpt: object | null; allowances: Record<string, object> }[] = [];
    const server = createServer(async (request, response) => {
      let text = "";
      for await (const chunk of request) text += String(chunk);
      heard.push(JSON.parse(text));
      response.writeHead(204).end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const stop = new AbortController();
    try {
      await agents.play([{ left: ROOM }]);
      note("xai");
      note("anthropic", new AgentError("broken", "The API stopped."));
      reportStandings({ http: new Http(signedFor(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), "worker"), workDir: folder, drawUntil: 80, signal: stop.signal, togetherMs: 10 });
      const [first] = await until(() => heard.length > 0 && heard, "the report");
      assert(first);
      // Whoever runs these tests may have a model of their own on this machine.
      const outside = first.models.filter(({ vendor }) => !["ollama", "lmstudio"].includes(vendor));
      assert.deepEqual(outside.map(({ vendor, state }) => [vendor, state]), [["anthropic", "ready"], ["openai", "ready"], ["google", "ready"], ["anthropic-api", "broken"], ["xai", "ready"]]);
      assert(first.chatgpt);
      assert.deepEqual(first.allowances, { codex: first.chatgpt });
    } finally {
      stop.abort();
      server.close();
    }
  });
});

describe("who plays which part", () => {
  it("is the same as it was before the registry", () => {
    const opus = "claude/claude-opus-5-5", sonnet = "claude/claude-sonnet-5-5", astra = "codex/gpt-6.2-astra", sol = "codex/gpt-6.2-sol";
    assert.deepEqual(Object.fromEntries(Object.entries(MODELS).map(([role, { provider, model, effort }]) => [role, `${provider}/${model} ${effort}`])), {
      writerClaude: `${opus} medium`, writerCodex: `${astra} medium`, writerGemini: "google/gemini-4-neon low", script: `${opus} low`, alternates: `${sonnet} low`,
      memeSituation: `${opus} low`, memeDialogue: `${astra} low`, memeWrong: `${opus} low`, drawing: `${sol} low`, drawingGemini: "google/gemini-4-hydrogen low", photo: `${sol} low`, character: `${opus} medium`,
      sameness: `${opus} low`, book: `${opus} medium`, crew: `${sonnet} medium`, tune: `${sonnet} low`, card: `${sonnet} low`, splicey: `${opus} low`, planner: `${opus} low`,
      critic: `${opus} medium`, notes: `${opus} medium`, coldViewer: `${sol} medium`, continuity: `${opus} medium`, brandAndClaims: `${sol} medium`,
      rightsAndLikeness: `${sonnet} medium`, soundOff: `${sol} medium`, pace: `${opus} medium`,
    });
  });

  it("is never somebody who can't do it", () => {
    assert.throws(() => play("google", "writer", "low", "images"), /needs images/);
    assert.throws(() => play("claude", "draw", "low"), /no draw model/);
    assert.throws(() => play("nobody", "writer", "low"), /no writer model/);
    assert.deepEqual(["claude", "codex", "google", "nobody"].map((id) => hasCapability(id, "images")), [true, true, false, false]);
    assert.deepEqual(["claude", "codex", "google"].filter((id) => hasCapability(id, "draw")), ["codex", "google"]);
  });

  it("has stand-ins, in the order they always had", () => {
    const names = (models: readonly Model[]): string[] => models.map(providerIn);
    assert.deepEqual(names(withStandIns(MODELS.script, "json")), ["claude", "codex", "google"]);
    assert.deepEqual(names(withStandIns(MODELS.writerGemini)), ["google", "claude", "codex"]);
    assert.deepEqual(names(withStandIns(MODELS.critic, "images")), ["claude", "codex"]);
  });

  it("follows what the API asks for by its own names", async () => {
    const asked = await writersFor(1, [{ vendor: "openai", model: "" }, { vendor: "google", model: "other" }, { vendor: "codex", model: "m" }], [], never);
    assert.deepEqual(asked.map(({ model }) => signed(model)), [{ vendor: "openai", model: MODELS.writerCodex.model }, { vendor: "google", model: "other" }, { vendor: "openai", model: "m" }]);
    // Everybody in the registry who writes can have a part. Whoever doesn't, or isn't in it, gets none.
    const others = await writersFor(1, [{ vendor: "openai-api", model: "" }, { vendor: "xai", model: "" }, { vendor: "nobody", model: "" }, { vendor: "fal", model: "" }], [], never);
    assert.deepEqual(others.map(({ model }) => `${providerIn(model)}/${model.model}`), ["openai/gpt-6.2-astra", "xai/grok-4.7"]);
    assert.deepEqual((await writersFor(1, [], ["xai", "google", "anthropic"], never)).map(({ model }) => providerIn(model)), ["claude", "google", "xai"]);
    assert.deepEqual(HOUSE.map((one) => signed(one).vendor), ["anthropic", "openai", "google"]);
  });
});

for (const [id, tool, name] of TOOLS) {
  describe(`the adapter of ${id}`, { skip: notOnWindows }, () => {
    const probe = async () => (await loadAdapter(entryOf(id), {})).probe(never);

    it("keeps every promise", async () => {
      await agents.play([{ fail: "Something broke." }]);
      const spent = (): number => readFileSync(join(folder, "bin", "requests.jsonl"), "utf8").split("\n").filter(Boolean).length;
      const brokenAsk = { model: { model: "m", effort: "low" }, role: "", prompt: "A toaster." } as const;
      assert.deepEqual(await verifyAdapterContract(entryOf(id), await loadAdapter(entryOf(id), {}), { spent, brokenAsk }), []);
      assert.equal(spent(), 1);
    });

    it("is asked by its own name in the registry", async () => {
      await agents.play([{ say: "Toast." }]);
      assert.equal(await askWords({ model: modelOf(id), role: "", prompt: "A toaster." }, { folder, signal: never, minutes: 1 }), "Toast.");
      assert.deepEqual((await agents.requests()).map((request) => request.tool), [tool]);
    });

    it("says whether somebody is signed in, and leaves nothing behind", async () => {
      const own = await mkdtemp(join(folder, "tmp-"));
      const { PATH: path, TMPDIR: usual } = process.env;
      process.env.TMPDIR = own;
      await agents.play([{ left: ROOM }]);
      const ready = await probe();
      assert.deepEqual([ready.state, ready.says], ["ready", `${name} works.`]);
      process.env.PATH = folder;
      try {
        const missing = await probe();
        assert.deepEqual([missing.state, missing.says], ["signIn", `${name} isn't installed on the worker's Mac.`]);
      } finally {
        process.env.PATH = path;
      }
      // Codex is asked how much is left, and has no other word for it.
      if (tool !== "codex") {
        await agents.play([{ signedOut: tool }]);
        const out = await probe();
        assert.deepEqual([out.state, out.says], ["signIn", `${name} isn't signed in on the worker's Mac.`]);
      }
      assert.deepEqual(await agents.requests(), [], "Nobody was asked for an answer.");
      assert.deepEqual(await readdir(own), []);
      await assert.rejects((await adapterFor(id)).probe(AbortSignal.abort(new Error("The worker stops."))), /worker stops/);
      if (usual === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = usual;
    });
  });
}

it("draws with Codex through its adapter, and only while there is room", { skip: notOnWindows }, async () => {
  const { draw } = await adapterFor("codex");
  assert(draw);
  const order = { recipe: { provider: "codex", model: "image_generation", prompt: "A toaster.", params: { aspect_ratio: "16:9" }, referenceAssetIds: [] }, references: [] };
  await agents.play([{ left: ROOM, draw: PNG, say: "" }]);
  const made = await draw(order, { folder, signal: never, until: 80 });
  assert.deepEqual([made.mime, made.rights, readFileSync(made.path, "base64")], ["image/png", "cleared", PNG]);
  await assert.rejects(draw(order, { folder, signal: never, until: 5 }), /Drawing waits/);
  assert.equal((await agents.requests()).length, 1);
  // Its word that there are no more drawings is final, so it is asked once and not twice.
  await agents.play([{ left: ROOM, drawsNoMore: 1_798_322_338 }]);
  await assert.rejects(drawFrame({ by: "codex", prompt: "A toaster.", images: [], aspect: "16:9" }, { folder, signal: never, until: 80 }), /^Later: Drawing waits until \w+day/);
  assert.equal((await agents.requests()).length, 1);
});

describe("a conversation", { skip: notOnWindows }, () => {
  const open = async (provider: string, tools?: string) => {
    const own = await mkdtemp(join(folder, "session-"));
    return { own, session: await openSession(modelOf(provider), { role: "You listen.", folder: own, ...(tools && { tools }) }) };
  };

  it("stays open with Claude, without any tool but ALM's", async () => {
    await agents.play([{ say: "Yes." }]);
    const { session } = await open("claude", "http://127.0.0.1:9/made-up");
    try {
      assert.deepEqual([await session.ask("a", "One?"), await session.ask("b", "Two?"), session.answers, session.isIdle], ["Yes.", "Yes.", 2, true]);
      const [first, second] = await agents.requests();
      assert.equal(first?.pid, second?.pid, "One Claude answers both.");
      const args = first?.args ?? [];
      const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];
      assert.deepEqual([after("--tools"), after("--allowedTools")], ["", "mcp__alm"]);
      assert(args.includes("--strict-mcp-config") && args.includes("--no-session-persistence"));
      assert.deepEqual(JSON.parse(after("--mcp-config") ?? ""), { mcpServers: { alm: { type: "http", url: "http://127.0.0.1:9/made-up" } } });
    } finally {
      await session.close();
    }
    assert.equal(session.isOpen, false);
  });

  it("is still what listens to him in his scenes", async () => {
    await agents.play([{ say: "{}" }]);
    const stacks = new Stacks(folder);
    await stacks.open("film");
    await stacks.say("film", "line", "He walks in.");
    const asked = await agents.requests();
    assert.deepEqual([asked.map((one) => one.tool), new Set(asked.map(({ pid }) => pid)).size], [["claude", "claude"], 1]);
    await stacks.closeAll();
  });

  it("goes on turn by turn with somebody who can't stay open", async () => {
    await agents.play([{ when: "Two?", say: "Four, and it is a longer answer." }, { say: "Three." }]);
    const { session, own } = await open("google");
    const heard: string[][] = [];
    let begun = 0;
    assert.equal(await session.ask("a", "One?"), "Three.");
    const said = await session.ask("b", "Two?", undefined, { onText: (blocks) => heard.push([...blocks]), onBegin: () => begun++, images: [{ mimeType: "image/png", data: PNG }] });
    assert.equal(said, "Four, and it is a longer answer.");
    assert.deepEqual(heard.at(-1), [said]);
    assert(heard.length > 1, "It arrives in pieces.");
    const [first, second] = await agents.requests();
    assert.notEqual(first?.pid, second?.pid);
    assert.doesNotMatch(first?.prompt ?? "", /Earlier/);
    assert.match(second?.prompt ?? "", /They said: One\?\nYou said: Three\.[\s\S]*pictures with this that you can't see[\s\S]*Two\?$/);
    assert.deepEqual([begun, session.answers, session.isIdle, await readdir(own)], [1, 2, true, []]);
    await session.close();
    await assert.rejects(session.ask("c", "Three?"), /Antigravity stopped/);
  });

  it("shows pictures turn by turn to somebody who can see them", async () => {
    await agents.play([{ say: "A dot." }]);
    const { session } = await open("codex");
    await session.ask("a", "What is it?", undefined, { images: [{ mimeType: "image/png", data: PNG }] });
    const [request] = await agents.requests();
    assert.deepEqual([request?.pictures, request?.prompt], [1, "What is it?"]);
    await session.close();
  });

  it("drops what nobody waits for, also turn by turn", async () => {
    await agents.play([{ when: "Old", hang: true }, { when: "Slow", hang: true }, { say: "New." }]);
    const { session } = await open("google");
    const started = (count: number) => until(async () => (await agents.requests()).length === count, "the tool to start");
    const old = failure(session.ask("line", "Old"));
    await started(1);
    const inLine = failure(session.ask("line", "In line"));
    const fresh = session.ask("line", "New");
    assert(await old instanceof Overtaken);
    assert(await inLine instanceof Overtaken);
    assert.equal(await fresh, "New.");
    assert.equal((await agents.requests()).length, 2, "The one in line never ran.");

    const slow = await failure(session.ask("line", "Slow", undefined, { patienceMs: 2_000 }));
    assert(slow instanceof AgentError && slow.trouble === "slow");
    const stop = new AbortController();
    const stopped = failure(session.ask("line", "Slow", stop.signal));
    await started(4);
    stop.abort(new Error("He changed his mind."));
    assert.match(String(await stopped), /changed his mind/);
    const cut = failure(session.ask("line", "Slow"));
    await started(5);
    await session.close();
    assert.match(String(await cut), /Antigravity stopped/);
    for (const { pid } of await agents.requests()) assert.throws(() => process.kill(pid, 0), "Nothing is left running.");
  });
});

describe("turn by turn", () => {
  const listen = (run: ModelRunner["run"]) => new TurnByTurn("google", { accepts: ["images"], run }, { model: { model: "m", effort: "low" }, role: "", folder });

  it("forgets an answer that came after it was dropped", async () => {
    const late = Promise.withResolvers<string>();
    const prompts: string[] = [];
    const session = listen(async ({ prompt }) => (prompts.push(prompt) === 1 ? late.promise : "New."));
    const stop = new AbortController();
    const dropped = failure(session.ask("a", "Old?", stop.signal));
    await until(() => prompts.length === 1, "the first question");
    stop.abort(new Error("He changed his mind."));
    assert.match(String(await dropped), /changed his mind/);
    late.resolve("Too late.");
    assert.equal(await session.ask("b", "New?"), "New.");
    assert.deepEqual([prompts, session.answers], [["Old?", "New?"], 1]);
  });

  it("fails in the same words as a single question, and says so in Settings", async () => {
    const broken = new Error("exit 1, and a line from a log");
    const missing = Object.assign(new Error("spawn agy ENOENT"), { code: "ENOENT" });
    const limit = new AgentError("limit", "Antigravity has used up its subscription for now.");
    let next: Error | undefined;
    const session = listen(async () => {
      if (next) throw next;
      return "Yes.";
    });
    const cases = [[broken, "broken", "Antigravity stopped before it finished."], [missing, "signIn", "Antigravity isn't installed on the worker's Mac."], [limit, "limit", limit.message]] as const;
    for (const [error, trouble, message] of cases) {
      next = error;
      const thrown = await failure(session.ask("a", "One?"));
      assert(thrown instanceof AgentError);
      assert.deepEqual([thrown.trouble, thrown.message], [trouble, message]);
      const { state, says } = known().standings.get("google") ?? {};
      assert.deepEqual([state, says], [trouble, message]);
    }
    next = undefined;
    assert.equal(await session.ask("a", "Two?"), "Yes.");
    assert.equal(known().standings.get("google")?.state, "ready");
  });

  it("never lets a picture's type into a path", async () => {
    const seen: string[] = [];
    const session = listen(async ({ images = [] }) => {
      seen.push(...images.map((path) => path.slice(path.lastIndexOf("turn-")).replace(/^turn-[^/\\]+[/\\]/, "")));
      return "Yes.";
    });
    const types = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml", "image/x/../../../out", "text/png", ""];
    await session.ask("a", "What are they?", undefined, { images: types.map((mimeType) => ({ mimeType, data: PNG })) });
    assert.deepEqual(seen, ["jpeg", "png", "webp", "gif", "jpeg", "jpeg", "jpeg", "jpeg"].map((end, index) => `picture-${index + 1}.${end}`));
  });
});

it("leaves nothing behind when Splicey can't be opened", async () => {
  const own = await mkdtemp(join(folder, "splicey-"));
  const closed = mock.method(SpliceyDesk.prototype, "close");
  const usual = MODELS.splicey;
  // Somebody who can't write.
  Object.assign(MODELS, { splicey: modelOf("higgsfield") });
  try {
    await assert.rejects(new Splicey(own).wake({ http: new Http(signedFor("http://127.0.0.1:9"), "worker"), signal: never } as unknown as JobContext), /Higgsfield can't write/);
    assert.equal(closed.mock.callCount(), 1);
    assert.deepEqual(await readdir(join(own, "splicey")), []);
  } finally {
    Object.assign(MODELS, { splicey: usual });
    closed.mock.restore();
  }
});

it("shows a writer pictures only when their entry says they can look, and signs with the API's names", { skip: notOnWindows }, async () => {
  const at = { rev: 1, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: { type: "owner", name: "Somebody" } };
  const projectId = newId();
  const picture = join(folder, "picture.png");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=32x32", "-frames:v", "1", picture]);
  const asset = { name: "A pot", sha256: "a".repeat(64), mime: "image/png", bytes: 10, media: "image", origin: "upload", rights: "cleared", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  const entities = [
    { ...at, id: projectId, kind: "project", projectId, data: { type: "commercial", title: "Porch", idea: "Two neighbors argue.", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false } },
    { ...at, id: "asset", kind: "asset", projectId, data: asset },
    { ...at, id: "reference", kind: "reference", projectId, data: { assetId: "asset", title: "A pot", borrow: "Its red." } },
  ];
  const made: { data: DataOf<"pitch"> }[] = [];
  const writes = { idFor: (step: string) => step, signedBy: () => writes, change: async (_: string, __: string, ops: typeof made) => void made.push(...ops), edit: async () => true };
  const ctx = {
    projectId, folder, signal: never, writes, progress: () => undefined, files: { download: async () => picture },
    http: { json: async (_: unknown, path: string) => ({ seq: 1, entities: path.includes("scope=project") ? entities : [] }) },
  } as unknown as JobContext;
  await agents.play([{ say: { title: "Toast", premise: "", why: "", parts: [{ rows: [], name: "", what: "", approach: "", lines: [{ row: "", speaker: "", text: "Hm.", action: "" }] }] } }]);
  const { pitchIds, problems } = (await pitch.run(ctx, { round: 1, writers: [] })) as { pitchIds: string[]; problems: string[] };
  assert.deepEqual(problems, []);
  assert.deepEqual(Object.fromEntries((await agents.requests()).map((one) => [one.tool, one.pictures])), { claude: 1, codex: 1, agy: 0 });
  assert.deepEqual(made.map(({ data }) => data.writer), HOUSE.map(signed));
  // A job that began before an update finds its own drafts again.
  assert.deepEqual(pitchIds, ["pitch/anthropic/claude-opus-5-5", "pitch/openai/gpt-6.2-astra", "pitch/google/gemini-4-neon"]);
});

describe("the adapter of higgsfield", { skip: notOnWindows }, () => {
  const command = fileURLToPath(new URL("./fake-higgsfield.mjs", import.meta.url));
  const ledger = join(folder, "ledger");

  it("keeps every promise over the CLI", async () => {
    process.env.HIGGSFIELD_FAKE_LEDGER = ledger;
    try {
      const adapter = await loadAdapter(entryOf("higgsfield"), { command });
      const spent = (): number => (existsSync(ledger) ? readFileSync(ledger, "utf8").split("\n").filter(Boolean).length : 0);
      assert.deepEqual(await verifyAdapterContract(entryOf("higgsfield"), adapter, { spent, orders: { refused: order("unknown setting"), lost: order("only an error") } }), []);
      assert.equal(spent(), 1);
      assert.equal(adapter.voice?.speech, adapter.media, "Voices wait in the same line as clips.");
    } finally {
      delete process.env.HIGGSFIELD_FAKE_LEDGER;
    }
  });

  it("says whether it can be used, in plain words", async () => {
    const probe = async (program: string) => {
      const { state, says } = await (await loadAdapter(entryOf("higgsfield"), { command: program })).probe(never);
      return `${state}: ${says}`;
    };
    assert.equal(await probe(command), "ready: Higgsfield works.");
    assert.match(await probe(join(folder, "missing")), /^signIn: .*couldn't be started/);
    process.env.HIGGSFIELD_FAKE_SIGNED_OUT = "1";
    try {
      assert.match(await probe(command), /^signIn: Higgsfield is signed out/);
    } finally {
      delete process.env.HIGGSFIELD_FAKE_SIGNED_OUT;
    }
    const garbled = join(folder, "garbled");
    await writeFile(garbled, "#!/bin/sh\necho nonsense\n", { mode: 0o755 });
    assert.equal(await probe(garbled), "broken: Higgsfield didn't answer.");
  });

  it("is the only one who can be paid, and runs the program from the settings", async () => {
    const at = (program: string) => connect(readConfig({ ALM_HIGGSFIELD: program }));
    // The other two work with a key, and connecting asks for none. Kie isn't switched on yet.
    assert.deepEqual([...at(command).keys()], ["higgsfield", "fal", "elevenlabs"]);
    assert.equal(await at(command).get("higgsfield")?.submit(order("good")), "00000000-0000-4000-8000-00000000000a");
    assert(await failure(at(join(folder, "missing")).get("higgsfield")!.submit(order("good"))) instanceof NotSent);
  });
});

it("can be bundled, with every adapter in it", async () => {
  const { build } = createRequire(new URL("../../../engines/package.json", import.meta.url))("esbuild") as typeof import("../../../engines/node_modules/esbuild/lib/main.js");
  const out = join(folder, "bundle");
  await mkdir(out);
  const entryPoints = ["registry", "index"].map((name) => fileURLToPath(new URL(`../src/providers/${name}.ts`, import.meta.url)));
  const { metafile, warnings } = await build({ entryPoints, bundle: true, platform: "node", format: "esm", outdir: out, outExtension: { ".js": ".mjs" }, metafile: true, logLevel: "silent" });
  assert.deepEqual(warnings, []);
  for (const { inputs } of Object.values(metafile.outputs)) {
    assert.equal(registry.adapters.length, 10);
    for (const name of registry.adapters) assert(Object.keys(inputs).some((path) => path.endsWith(`providers/adapters/${name}.ts`)), name);
  }
  // Read from the bundle alone, away from the source.
  const bundled = (await import(pathToFileURL(join(out, "registry.mjs")).href)) as { adapterFor: typeof adapterFor };
  const used = new Set<string>();
  for (const { id, adapter } of registry.providers) {
    assert.equal((await bundled.adapterFor(id)).id, id);
    used.add(adapter);
  }
  assert.deepEqual([...used].sort(), registry.adapters.toSorted(), "each of them was loaded");
});
