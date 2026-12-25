// Splicey and the page's own controls: his tools, what they ask the page for, and the cards in his answers. With a pretend studio, Claude and page, and no API.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { components, genuiPrompt } from "../../web/src/genui/catalog.ts";
import { type DataOf, newId } from "../../web/src/protocol/index.ts";
import { type Ask, type AskAnswer, type ScreenMap, ask as askShape } from "../../web/src/protocol/splicey.ts";
import { Http } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";
import { withIds } from "../src/splicey/answer.ts";
import { SpliceyDesk } from "../src/splicey/desk.ts";
import { Hands } from "../src/splicey/hands.ts";
import { Names } from "../src/splicey/names.ts";
import { roleOfSplicey, Splicey } from "../src/splicey/splicey.ts";
import { Studio } from "../src/splicey/studio.ts";
import { fakeAgents } from "./fake-agents.ts";
import { signedFor } from "./fake-api.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-splicey-ui-"));
const agents = await fakeAgents(join(folder, "agents"));
const gail: DataOf<"character"> = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
const personId = newId();
const entities = [{ id: personId, kind: "character", projectId: null, rev: 1, data: gail, deleted: false, updatedAt: "2026-01-01T00:00:00Z", updatedBy: { type: "owner", name: "Director" } }];

const map: ScreenMap = { page: "/cast", title: "Everybody.", size: [100, 100], things: [{ name: "gail", is: "person", id: personId, label: "Gail", box: [0, 0, 1, 1] }] };
const asked: Ask[] = [];
const said: string[] = [];
let page: (ask: Ask) => AskAnswer;
beforeEach(() => {
  asked.length = said.length = 0;
  page = () => ({ isDone: true, says: "Done.", map });
});

/** The API as far as a turn needs it. `/ask` goes to the page and comes back as the page's answer. */
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const { pathname } = new URL(request.url ?? "/", "http://studio.test");
  const send = (answer: object): void => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(answer));
  };
  if (pathname === "/api/sync") return send({ seq: 1, entities });
  if (pathname.endsWith("/said")) {
    said.push(body.reply);
    return send({});
  }
  if (pathname.endsWith("/ask")) {
    const what = askShape.parse(body.ask);
    asked.push(what);
    return send({ answer: page(what) });
  }
  response.writeHead(404).end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const http = new Http(signedFor(`http://127.0.0.1:${(server.address() as AddressInfo).port}`), "test");
const context = () => ({ http, files: {}, jobId: newId(), lease: "lease", projectId: null, signal: new AbortController().signal }) as unknown as JobContext;

const desk = await SpliceyDesk.open();
const splicey = new Splicey(join(folder, "work"));
after(async () => {
  await splicey.close();
  await desk.close();
  server.closeAllConnections();
  server.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
});

const rpc = async (method: string, params: object = {}) => (await (await fetch(desk.url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
async function use(name: string, args: object = {}): Promise<{ text: string; isError: boolean }> {
  const { content, isError = false } = await rpc("tools/call", { name, arguments: args });
  return { text: content[0].text, isError };
}

it("offers `snapshot` and `act`, and says that `act` never spends", async () => {
  const { tools } = (await rpc("tools/list")) as { tools: { name: string; description: string; inputSchema: { required: string[] } }[] };
  const [snapshot, act] = ["snapshot", "act"].map((name) => tools.find((one) => one.name === name));
  assert.match(snapshot?.description ?? "", /controls that can be used now/);
  assert.match(act?.description ?? "", /never spends[\s\S]*CostQuote[\s\S]*ask the director[\s\S]*`press`/);
  assert.deepEqual(act?.inputSchema.required, ["ref", "action"]);
  assert.match((await use("act", { ref: "c1", action: "press" })).text, /That turn is over/);
  assert.deepEqual(asked, []);
});

it("asks the page for both, and passes on what it says", async () => {
  const ctx = context();
  const studio = new Studio(http);
  await studio.refresh(ctx.signal);
  const hands = new Hands(studio, ctx, ctx.signal, undefined, []);
  desk.hands = hands;
  page = (what) => (what.do === "snapshot"
    ? { isDone: true, says: "These can be used now.", hasMore: true, controls: [
      { ref: "c1", is: "slider", label: "Volume", value: 40, min: 0, max: 100, step: 1, actions: ["setValue"] },
      { ref: "c2", is: "segmented-control", label: "Who", value: personId, items: [{ value: personId, label: "Gail" }], actions: ["setValue"] },
      { ref: "c3", is: "button", label: "Shoot", onlyDirector: "Sends 4 shots off", actions: [] },
    ] }
    : what.do === "act" && what.ref === "c3" ? { isDone: false, says: "Only the director can do this: Sends 4 shots off" } : { isDone: true, says: "Done.", map });
  const seen = await use("snapshot");
  assert.equal(seen.isError, false);
  assert.match(seen.text, /\[c1\] slider · “Volume” · now 40 · from 0 to 100 in steps of 1 · act: setValue/);
  assert.match(seen.text, /\[c2\] [^\n]*now "person1" · can be "person1" \(Gail\)/, "No id is in it.");
  assert.match(seen.text, /\[c3\] button · “Shoot” · not with act: Sends 4 shots off\n/);
  assert.match(seen.text, /The page has more than these\./);
  assert.match((await use("act", { ref: "[c1]", action: "setValue", value: 65 })).text, /^Done\.[\s\S]*Page \/cast: Everybody\./);
  await use("act", { ref: "c2", action: "setValue", value: "person1" });
  const refused = await use("act", { ref: "c3", action: "press" });
  assert.deepEqual(refused, { text: "Only the director can do this: Sends 4 shots off", isError: true });
  assert.deepEqual(asked, [{ do: "snapshot" }, { do: "act", ref: "c1", action: "setValue", value: 65 }, { do: "act", ref: "c2", action: "setValue", value: personId }, { do: "act", ref: "c3", action: "press" }]);
  // Neither another action of the SDK's nor a price gets as far as the page.
  assert.equal((await use("act", { ref: "c1", action: "expect" })).isError, true);
  await use("act", { ref: "c3", action: "press", price: 18.75 });
  assert.deepEqual(asked.slice(4), [{ do: "act", ref: "c3", action: "press" }]);
});

it("tells Splicey about every card, in few words", async () => {
  const role = await roleOfSplicey();
  assert.match(role, /^You are Splicey/);
  assert(role.includes(genuiPrompt()));
  assert.deepEqual(Object.keys(components), ["TakeComparison", "CostQuote", "PitchDiff", "CharacterCard", "ConnectProvider"]);
  for (const name of Object.keys(components)) assert(role.includes(`- ${name} {`), name);
  assert(role.slice(role.indexOf("# Cards")).length < 2_800);
  assert.doesNotMatch(role, /@[\w-]+\.\w|\/Users\/|\/home\/|https?:\/\//);
});

it("has a card with ids for the page, and with short names for Splicey", async () => {
  const card = (castId: string) => `She's ready.\n{"op":"add","path":"/root","value":"a"}\n${JSON.stringify({ op: "add", path: "/elements/a", value: { type: "CharacterCard", props: { castId, note: "person1 waits" }, children: [] } })}`;
  await agents.play([{ tool: "claude", calls: [{ name: "act", args: { ref: "c1", action: "press" } }], say: card("person1") }]);
  const { reply } = await splicey.say(context(), "show me Gail", { ask: "splicey", step: "say", page: "p1", map });
  assert.equal(reply, card(personId));
  assert.deepEqual(asked, [{ do: "act", ref: "c1", action: "press" }]);
  assert(said.length > 0);
  const [request] = await agents.requests();
  assert(request?.role.includes(genuiPrompt()), "The running Claude has it too.");
  assert.doesNotMatch(request?.prompt ?? "", /[0-9a-f]{8}-[0-9a-f]{4}/);
});

it("leaves words and a half-written card as they are", () => {
  const names = new Names(() => "character");
  names.of(personId);
  const half = 'person1 is in it.\n{"op":"add","path":"/elements/a","value":{"type":"CharacterCard","props":{"castId":"person1"';
  assert.equal(withIds(half, names), half);
});

it("keeps the key of a card that looks like a short name", () => {
  const names = new Names(() => "character");
  assert.equal(names.of(personId), "person1");
  const card = (castId: string) => `{"op":"add","path":"/root","value":"person1"}\n${JSON.stringify({ op: "add", path: "/elements/person1", value: { type: "CharacterCard", props: { castId, note: "person1" }, children: ["person1"] } })}`;
  assert.equal(withIds(card("person1"), names), card(personId));
  // A card may also come in parts.
  const parts = (id: string) => [
    { op: "replace", path: "/elements/person1/props", value: { castId: id, note: "person1" } },
    { op: "replace", path: "/elements/person1/props/castId", value: id },
    { op: "add", path: "/elements/person1/props/takeIds", value: [id] },
    { op: "add", path: "/elements/person1/props/takeIds/0", value: id },
    { op: "add", path: "/elements/person1/props/note", value: "person1" },
  ].map((patch) => JSON.stringify(patch)).join("\n");
  // Only the last one is words.
  assert.equal(withIds(parts("person1"), names), [...parts(personId).split("\n").slice(0, 4), parts("person1").split("\n")[4]].join("\n"));
});

it("leaves JSON that is no card as it is", () => {
  const names = new Names(() => "character");
  names.of(personId);
  const lines = [
    '{ "castId": "person1", "person1": ["person1"] }',
    '{"props":{"castId":"person1"}}',
    '{"op":"add","path":"/state/person1","value":{"props":{"castId":"person1"}}}',
    '{"op":"remove","path":"/elements/person1","value":{"props":{"castId":"person1"}}}',
    '{"op":"add","path":"/elements/person1/children","value":["person1"]}',
    '{"op":"add","path":"/elements/person1","value":"person1"}',
  ].join("\n");
  assert.equal(withIds(lines, names), lines);
});

it("can be bundled with the cards", async () => {
  const { build } = createRequire(new URL("../../../engines/package.json", import.meta.url))("esbuild") as typeof import("../../../engines/node_modules/esbuild/lib/main.js");
  const { metafile, warnings } = await build({ entryPoints: [fileURLToPath(new URL("../src/splicey/splicey.ts", import.meta.url))], bundle: true, platform: "node", format: "esm", write: false, outdir: folder, metafile: true, logLevel: "silent" });
  assert.deepEqual(warnings, []);
  const inputs = Object.keys(metafile.inputs);
  assert(inputs.some((path) => path.endsWith("genui/catalog.ts")));
  assert(!inputs.some((path) => /node_modules\/react(-dom)?\//.test(path)), "The worker needs no React.");
});
