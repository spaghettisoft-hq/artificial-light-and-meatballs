// ElevenLabs' adapter against a fake of its API. The answers have the shapes in its OpenAPI document. No key, no money.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { inspect } from "node:util";
import make, { type Options } from "../src/providers/adapters/elevenlabs.ts";
import { NotSent, type Order, type Provider } from "../src/providers/provider.ts";
import { getProvider, loadAdapter, verifyAdapterContract } from "../src/providers/registry.ts";
import type { ProviderEntry } from "../src/providers/types.ts";
import { type Answer, fakeService, type Heard, holdsSecret, json, nobodyThere, REFUSED, SECRET, UNCLEAR } from "./fake-service.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-elevenlabs-"));
after(() => rm(folder, { recursive: true, force: true }));
const never = new AbortController().signal;
const entry = getProvider("elevenlabs") ?? assert.fail();
const at = (url: string): ProviderEntry => ({ ...entry, http: { baseUrl: url } });
const VOICE = "21m00Tcm4TlvDq8ikWAM";
const line = (text = "Is that my pot?", params: Order["recipe"]["params"] = { voice_id: VOICE, speed: 1.1 }): Order => ({
  recipe: { provider: "elevenlabs", model: "eleven_v3", prompt: text, params, referenceAssetIds: [] },
  references: [],
});
const isPaid = ({ method }: Heard): boolean => method === "POST";
const failure = (work: Promise<unknown>): Promise<unknown> => work.then(() => assert.fail("It worked."), (error: unknown) => error);

/** An account that speaks what it is told, keeps it in its history and counts its characters. */
async function open(routes: Readonly<Record<string, Answer>> = {}, options: Options = {}, secret = SECRET) {
  const history: { history_item_id: string; text: string; [more: string]: unknown }[] = [];
  let used = 100;
  let spent = 0;
  const { url, heard } = await fakeService((one, response, request) => {
    const special = Object.keys(routes).find((path) => one.path.startsWith(path));
    if (special) return routes[special]?.(one, response, request);
    if (one.path === "/user/subscription") return json(response, 200, { tier: "creator", character_count: used, character_limit: 1_000, status: "active" });
    if (isPaid(one)) {
      const { text, model_id } = JSON.parse(one.body) as { text: string; model_id: string };
      if (text === "[refuse]") return json(response, 422, { detail: { status: "invalid", message: `Not with ${one.headers["xi-api-key"]}.` } });
      spent += 1;
      if (text === "[lost]") return void request.socket.destroy();
      history.push({ history_item_id: `item${history.length}`, request_id: "r", voice_id: one.path.split("/").at(-1), model_id, text, date_unix: Math.floor(Date.now() / 1000), character_count_change_from: used, character_count_change_to: used + text.length, content_type: "audio/mpeg", state: "created" });
      used += text.length;
      return void response.writeHead(200, { "content-type": "audio/mpeg" }).end("a voice");
    }
    if (one.path === "/history") return json(response, 200, { history, has_more: false });
    const item = history.find(({ history_item_id }) => one.path.split("/")[2] === history_item_id);
    if (!item) return json(response, 404, { detail: { message: "Not found" } });
    if (one.path.endsWith("/audio")) return void response.writeHead(200, { "content-type": "audio/mpeg" }).end("a voice");
    json(response, 200, item);
  });
  const adapter = make(at(url), { secret }, options);
  const speech: Provider = adapter.voice?.speech ?? assert.fail();
  return { adapter, speech, heard, url, spent: () => spent };
}

it("keeps every adapter's promises, loaded the way the worker does, and stays switched off", async () => {
  const { url, spent } = await open();
  const adapter = await loadAdapter(at(url), { secret: SECRET });
  assert.deepEqual(await verifyAdapterContract(entry, adapter, { spent, secret: SECRET, orders: { refused: line("[refuse]"), lost: line("[lost]") } }), []);
  assert.equal(entry.enabledByDefault, false);
});

it("speaks a line once, finds it in the history, and brings it home", async () => {
  const { speech, heard } = await open();
  assert.equal(await speech.quote(line(), never), 1_500, "one credit for each character");
  assert.equal(heard.filter(isPaid).length, 0);

  const id = await speech.submit(line());
  const [sent, ...more] = heard.filter(isPaid);
  assert.equal(more.length, 0);
  assert.equal(sent?.path, `/text-to-speech/${VOICE}`);
  assert.deepEqual(JSON.parse(sent?.body ?? ""), { text: "Is that my pot?", model_id: "eleven_v3", voice_settings: { speed: 1.1 } });
  assert(heard.every(({ headers }) => headers["xi-api-key"] === SECRET));
  const asked = heard.find(({ path }) => path === "/history");
  assert.equal(asked?.query.get("voice_id"), VOICE);
  assert(Number(asked?.query.get("date_after_unix")) > 0);

  assert.deepEqual(await speech.poll(id, never), { state: "succeeded", chargedCenticredits: 1_500 });
  const made = await speech.fetch(id, folder, never);
  assert.equal(dirname(made.path), folder);
  assert.equal(await readFile(made.path, "utf8"), "a voice");
  assert.deepEqual([made.mime, made.rights, made.rightsNote], ["audio/mpeg", "cleared", "ElevenLabs, on the creator plan."]);
  assert.equal(await speech.cancel(id), false);
});

describe("whether ElevenLabs may have spoken the line", () => {
  for (const status of REFUSED) {
    it(`certainly didn't after a ${status}`, async () => {
      const { speech, heard } = await open({ "/text-to-speech": (one, response) => json(response, status, { detail: { message: `Not with ${one.headers["xi-api-key"]}.` } }) });
      const error = await failure(speech.submit(line()));
      assert(error instanceof NotSent);
      assert.match(error.message, /^ElevenLabs .*\.$/);
      assert(!holdsSecret(inspect(error, { depth: null, showHidden: true })));
      assert.equal(heard.filter(isPaid).length, 1);
    });
  }

  for (const [what, answer] of Object.entries(UNCLEAR)) {
    it(`isn't known after ${what}, and it asks only once`, async () => {
      const { speech, heard } = await open({ "/text-to-speech": answer }, { speakMs: 300 });
      const error = await failure(speech.submit(line()));
      assert(error instanceof Error && !(error instanceof NotSent), inspect(error));
      assert(!holdsSecret(inspect(error, { depth: null, showHidden: true })));
      assert.equal(heard.filter(isPaid).length, 1);
    });
  }

  // By then the line is spoken, so not even a plain no from the history means that nothing was charged.
  const afterwards: Record<string, Answer> = {
    "refuses the key": (_heard, response) => json(response, 401, {}),
    "answers nonsense": (_heard, response) => void response.writeHead(200).end(`<html>${SECRET}`),
    "doesn't know the line": (_heard, response) => json(response, 200, { history: [] }),
  };
  for (const [what, answer] of Object.entries(afterwards)) {
    it(`isn't known when it spoke and its history ${what}`, async () => {
      const { speech, spent } = await open({ "/history": answer });
      const error = await failure(speech.submit(line()));
      assert(error instanceof Error && !(error instanceof NotSent), inspect(error));
      assert(!holdsSecret(inspect(error, { depth: null, showHidden: true })));
      assert.equal(spent(), 1);
    });
  }

  it("isn't denied when the plan refuses the key after the line was spoken, only before", async () => {
    let isRefused = false;
    const { speech, spent } = await open({
      "/user/subscription": (_heard, response) =>
        isRefused ? json(response, 401, { detail: { message: SECRET } }) : json(response, 200, { tier: "creator", character_count: 0, character_limit: 1_000 }),
    });
    const id = await speech.submit(line());
    isRefused = true;
    const late = await failure(speech.fetch(id, folder, never));
    assert(late instanceof Error && !(late instanceof NotSent), inspect(late));
    assert.match(late.message, /doesn't accept this API key/);
    const early = await failure(speech.submit(line()));
    assert(early instanceof NotSent, inspect(early));
    assert.match(early.message, /doesn't accept this API key/);
    for (const error of [late, early]) assert(!holdsSecret(inspect(error, { depth: null, showHidden: true })));
    assert.equal(spent(), 1);
  });

  it("isn't denied when the id of a spoken line is wrong, only when the voice's is", async () => {
    const { speech, heard } = await open();
    for (const id of ["../user", "..", "item0/audio", "item0?x", ""]) {
      for (const work of [speech.poll(id, never), speech.fetch(id, folder, never)]) {
        const error = await failure(work);
        assert(error instanceof Error && !(error instanceof NotSent), inspect(error));
        assert.match(error.message, /isn't an id/);
      }
      await assert.rejects(speech.submit(line("Hi", { voice_id: id })), (error) => error instanceof NotSent && /isn't an id/.test(error.message));
    }
    assert(heard.every(({ path }) => path === "/user/subscription"));
  });

  it("certainly didn't when it was never asked", async () => {
    const away = make(at(await nobodyThere()), { secret: SECRET }).voice?.speech ?? assert.fail();
    await assert.rejects(away.submit(line()), NotSent);
    const noPlan: Answer[] = [(_heard, response) => json(response, 500, {}), (_heard, response) => json(response, 401, {}), (_heard, _response, request) => void request.socket.destroy()];
    for (const answer of noPlan) {
      const { speech, heard } = await open({ "/user/subscription": answer });
      await assert.rejects(speech.submit(line()), NotSent);
      assert.equal(heard.filter(isPaid).length, 0);
    }
    const { speech, heard } = await open();
    for (const order of [line("x".repeat(901)), line(" "), line("Hi", {}), line("Hi", { voice_id: "../user" }), line("Hi", { voice_id: ".." })]) await assert.rejects(speech.submit(order), NotSent);
    assert.equal(heard.filter(isPaid).length, 0);
  });
});

it("tries its key for nothing, and never sends it anywhere without https", async () => {
  const { adapter, heard } = await open();
  assert.equal((await adapter.probe(never)).state, "ready");
  assert.deepEqual(heard.map(({ method, path }) => `${method} ${path}`), ["GET /user/subscription"]);
  const wrong = await open({ "/user": (_heard, response) => json(response, 401, { detail: { message: SECRET } }) });
  const { state, says } = await wrong.adapter.probe(never);
  assert.deepEqual([state, says], ["signIn", "ElevenLabs doesn't accept this API key."]);
  assert.equal((await make(at(wrong.url), {}).probe(never)).state, "signIn");
  assert.throws(() => make(at("http://api.elevenlabs.io/v1"), { secret: SECRET }), /won't send a key/);
});
