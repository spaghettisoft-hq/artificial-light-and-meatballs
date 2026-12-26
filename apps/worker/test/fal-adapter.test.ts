// fal.ai's adapter against a fake of its queue. The answers have the shapes in fal's documentation. No key, no money.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { inspect } from "node:util";
import make, { type Options } from "../src/providers/adapters/fal.ts";
import { NotSent, type Order, type Provider } from "../src/providers/provider.ts";
import { getProvider, loadAdapter, verifyAdapterContract } from "../src/providers/registry.ts";
import type { Access, ProviderEntry } from "../src/providers/types.ts";
import { type Answer, fakeService, type Heard, holdsSecret, json, nobodyThere, REFUSED, SECRET, UNCLEAR } from "./fake-service.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-fal-"));
after(() => rm(folder, { recursive: true, force: true }));
const picture = join(folder, "start.webp");
await writeFile(picture, "a picture");

const never = new AbortController().signal;
const entry = getProvider("fal") ?? assert.fail();
const REQUEST = "764cabcf-b745-4b3e-ae38-1200304cf45b";
const CLIP = "kling/v4/image-to-video";
const PICTURE = "google/nano-banana-3";

const at = (url: string): ProviderEntry => ({ ...entry, http: { baseUrl: url, dialect: { ...entry.http?.dialect, platformUrl: `${url}/v1` } } });
const start: Order["references"][number] = { assetId: "a", path: picture, role: "start_image_url" };
const clip = (prompt = "A pot", params: Order["recipe"]["params"] = {}, references: Order["references"] = [start]): Order => ({
  recipe: { provider: "fal", model: CLIP, prompt, params: { roles: { a: "start_image_url" }, ...params }, referenceAssetIds: ["a"] },
  references,
});
const drawing = (prompt = "A pot", params: Order["recipe"]["params"] = {}): Order => ({ recipe: { provider: "fal", model: PICTURE, prompt, params, referenceAssetIds: [] }, references: [] });

const isPaid = ({ method }: Heard): boolean => method === "POST";
const taken: Answer = (_heard, response) =>
  json(response, 200, { status: "IN_QUEUE", request_id: REQUEST, response_url: "https://example.com/x", status_url: "https://example.com/x/status", cancel_url: "https://example.com/x/cancel", queue_position: 0 });
const bill = (cost: number) => ({ billing_events: [{ request_id: REQUEST, endpoint_id: CLIP, timestamp: "2026-12-24T10:00:00Z", quantity: 5, unit: "second", unit_price: 0.235, cost_subtotal: cost, cost_discount: 0, cost_total: cost }], next_cursor: null, has_more: false });

/** A fal that takes every order and has the rest as given. A path without its app gets the 405 of the real one. */
async function open(routes: Readonly<Record<string, Answer>> = {}, options: Options = {}, access: Access = { secret: SECRET }) {
  const { url, heard } = await fakeService((one, response, request) => {
    const found = Object.keys(routes).find((path) => one.path.endsWith(path));
    if (found) return routes[found]?.(one, response, request);
    if (isPaid(one)) return taken(one, response, request);
    if (one.path === "/v1/models/pricing") return json(response, 200, { prices: [], next_cursor: null, has_more: false });
    json(response, 405, {});
  });
  const adapter = make(at(url), access, options);
  const media: Provider = adapter.media ?? assert.fail();
  return { adapter, media, heard, url };
}
const failure = (work: Promise<unknown>): Promise<unknown> => work.then(() => assert.fail("It worked."), (error: unknown) => error);

it("keeps every adapter's promises, loaded the way the worker does, and stays switched off", async () => {
  let spent = 0;
  const { url } = await fakeService((heard, response, request) => {
    if (!isPaid(heard)) return json(response, 200, {});
    if (heard.body.includes("[refuse]")) return json(response, 422, { detail: [{ loc: ["body", "prompt"], msg: `Not with ${heard.headers.authorization}`, type: "content_policy_violation" }] });
    spent += 1;
    request.socket.destroy();
  });
  const adapter = await loadAdapter(at(url), { secret: SECRET });
  assert.deepEqual(await verifyAdapterContract(entry, adapter, { spent: () => spent, secret: SECRET, orders: { refused: drawing("[refuse]"), lost: clip("[lost]") } }), []);
  assert.equal(spent, 1);
  assert.equal(entry.enabledByDefault, true);
});

describe("a job at fal, from its price to its file", () => {
  it("goes through the queue once and brings the file home without the key", async () => {
    const cdn = await fakeService((_heard, response) => void response.writeHead(200, { "content-type": "video/mp4" }).end("a clip"));
    const states = [
      { status: "IN_QUEUE", request_id: REQUEST, queue_position: 2 },
      { status: "IN_PROGRESS", request_id: REQUEST, logs: [] },
      { status: "COMPLETED", request_id: REQUEST, logs: [], metrics: { inference_time: 3.42 } },
    ];
    const { media, heard } = await open({
      "/status": (_heard, response) => json(response, 200, states.shift()),
      "/billing-events": (_heard, response) => json(response, 200, bill(1.175)),
      [`/requests/${REQUEST}`]: (_heard, response) => json(response, 200, { video: { url: `${cdn.url}/files/../../clip.mp4`, content_type: "video/mp4", file_name: "../../clip.mp4", file_size: 6 } }),
      "/cancel": (_heard, response) => json(response, 400, { status: "ALREADY_COMPLETED" }),
    });

    assert.equal(await media.quote(clip(), never), 118);
    assert.equal(heard.length, 0, "a quote sends nothing");

    const id = await media.submit(clip());
    // Only the owner and the app, whatever the model is called.
    assert.equal(id, `kling/v4/requests/${REQUEST}`);
    const [sent] = heard;
    assert.deepEqual([sent?.method, sent?.path, sent?.headers.authorization], ["POST", `/${CLIP}`, `Key ${SECRET}`]);
    assert.deepEqual(JSON.parse(sent?.body ?? ""), {
      prompt: "A pot", duration: 5, resolution: "1080p", hdr: false, start_image_url: `data:image/webp;base64,${Buffer.from("a picture").toString("base64")}`,
    });

    assert.deepEqual(await media.poll(id, never), { state: "running", message: "In line at fal.ai" });
    assert.deepEqual(await media.poll(id, never), { state: "running", message: "Rendering at fal.ai" });
    assert.deepEqual(await media.poll(id, never), { state: "succeeded", chargedCenticredits: 118 });

    const made = await media.fetch(id, folder, never);
    assert.equal(dirname(made.path), folder);
    assert.equal(await readFile(made.path, "utf8"), "a clip");
    assert.deepEqual([made.mime, made.rightsNote], ["video/mp4", "Made with kling/v4 on fal.ai."]);
    assert.equal(cdn.heard.length, 1);
    assert.equal(cdn.heard[0]?.headers.authorization, undefined);
    assert(!holdsSecret(JSON.stringify(cdn.heard)));

    assert.equal(await media.cancel(id), false);
    assert.equal(heard.filter(isPaid).length, 1);
    assert.deepEqual([heard.at(-1)?.method, heard.at(-1)?.path], ["PUT", `/${id}/cancel`]);
  });

  it("sends several pictures as a list and brings a drawing home", async () => {
    const { media, heard, url } = await open({
      "/file": (_heard, response) => void response.writeHead(200, { "content-type": "application/octet-stream" }).end("a drawing"),
      [`/requests/${REQUEST}`]: (_heard, response) => json(response, 200, { images: [{ url: `${url}/file`, content_type: "image/png" }], description: "" }),
    });
    const role = "image_urls";
    const order = { ...drawing(), references: [{ ...start, role }, { ...start, assetId: "b", role }] };
    const id = await media.submit({ ...order, recipe: { ...order.recipe, model: `${PICTURE}/edit` } });
    assert.equal(id, `${PICTURE}/requests/${REQUEST}`);
    assert.equal((JSON.parse(heard[0]?.body ?? "") as { image_urls: string[] }).image_urls.length, 2);
    const made = await media.fetch(id, folder, never);
    assert.deepEqual([made.mime, made.path], ["image/png", join(folder, "take.png")]);
  });

  it("only says a job is stopped when fal took it out of the queue", async () => {
    let answer: [number, string] = [202, "CANCELLATION_REQUESTED"];
    const { media } = await open({ "/cancel": (_heard, response) => json(response, answer[0], { status: answer[1] }) });
    const id = `kling/v4/requests/${REQUEST}`;
    assert.equal(await media.cancel(id), false);
    answer = [404, "NOT_FOUND"];
    assert.equal(await media.cancel(id), false);
    answer = [200, "OK"];
    assert.equal(await media.cancel(id), true);
    assert.deepEqual(await media.poll(id, never), { state: "failed", why: "fal.ai stopped this one before it began.", chargedCenticredits: 0 });
  });

  it("never takes a 202 for a stopped job, whatever it says, and still asks for the bill", async () => {
    for (const word of ["OK", "CANCELLATION_REQUESTED"]) {
      let cost: number | undefined;
      const { media, heard } = await open({
        "/cancel": (_heard, response) => json(response, 202, { status: word }),
        "/status": (_heard, response) => json(response, 200, { status: "COMPLETED", request_id: REQUEST }),
        "/billing-events": (_heard, response) => json(response, 200, cost === undefined ? { billing_events: [], next_cursor: null, has_more: false } : bill(cost)),
      });
      const id = `kling/v4/requests/${REQUEST}`;
      assert.equal(await media.cancel(id), false, word);
      assert.deepEqual(await media.poll(id, never), { state: "running", message: "Checking what it cost" }, word);
      cost = 1.175;
      assert.deepEqual(await media.poll(id, never), { state: "succeeded", chargedCenticredits: 118 }, word);
      assert.deepEqual(heard.map(({ path }) => path.split("/").at(-1)), ["cancel", "status", "billing-events", "status", "billing-events"]);
    }
  });

  it("says why a job failed, without the key", async () => {
    const { media } = await open({
      "/status": (_heard, response) => json(response, 200, { status: "COMPLETED", request_id: REQUEST, error: `The runner\nsaw ${SECRET}.`, error_type: "runner_server_error" }),
      "/billing-events": (_heard, response) => json(response, 200, bill(0)),
    });
    assert.deepEqual(await media.poll(`kling/v4/requests/${REQUEST}`, never), { state: "failed", why: "fal.ai couldn't finish this one: The runner saw ….", chargedCenticredits: 0 });
  });

  it("knows a no of the safety filter from any other end, by its code before its words", async () => {
    const ends: [object, string | undefined][] = [
      [{ error: "The request was rejected.", error_type: "content_policy_violation" }, "content_policy"],
      [{ error: { detail: [{ loc: ["body", "prompt"], msg: "Flagged.", type: "content_policy_violation", input: "a prompt about nsfw" }] } }, "content_policy"],
      [{ error: "NSFW content detected" }, "nsfw"],
      [{ error: "Stopped by the safety filter" }, "safety_filter"],
      [{ error: "This looks like copyrighted material" }, "ip_detected"],
      [{ error: "The runner ran out of memory", error_type: "runner_server_error" }, undefined],
      [{ error: "Rate policy: ask again in a minute" }, undefined],
    ];
    for (const [answer, moderation] of ends) {
      const { media } = await open({
        "/status": (_heard, response) => json(response, 200, { status: "COMPLETED", request_id: REQUEST, ...answer }),
        "/billing-events": (_heard, response) => json(response, 200, bill(0)),
      });
      const end = await media.poll(`kling/v4/requests/${REQUEST}`, never);
      assert(end.state === "failed", JSON.stringify(answer));
      assert.deepEqual([end.moderation, end.chargedCenticredits], [moderation, 0], JSON.stringify(answer));
      assert.match(end.why, moderation ? /safety filter turned this one down/ : /couldn't finish/);
    }
  });

  it("says that nothing was sent when the filter turns a request down, and that it was the filter", async () => {
    const detail = [{ loc: ["body", "prompt"], msg: "The content could not be processed.", type: "content_policy_violation", input: "x" }];
    const { media } = await open({ "/image-to-video": (_heard, response) => json(response, 422, { detail }) });
    const error = await media.submit(clip()).then(() => undefined, (one: unknown) => one);
    assert(error instanceof NotSent);
    assert.equal(error.moderation, "content_policy");
    const { media: other } = await open({ "/image-to-video": (_heard, response) => json(response, 422, { detail: [{ loc: ["body", "duration"], msg: "Too long.", type: "value_error" }] }) });
    const plain = await other.submit(clip()).then(() => undefined, (one: unknown) => one);
    assert(plain instanceof NotSent && plain.moderation === undefined);
  });

  it("never opens an address that isn't a job's", async () => {
    const { media, heard } = await open();
    for (const id of [REQUEST, "../v4/requests/x", "kling/v4/requests/../../x", "kling/v4/requests/x?y", "kling/v4/requests/x/cancel"]) await assert.rejects(media.poll(id, never), /isn't a job/, id);
    assert.equal(heard.length, 0);
  });
});

describe("what fal charged", () => {
  const id = `kling/v4/requests/${REQUEST}`;
  const done: Answer = (_heard, response) => json(response, 200, { status: "COMPLETED", request_id: REQUEST });

  it("waits a little for the bill, and then never guesses", async () => {
    let clock = 0;
    const { media } = await open({ "/status": done, "/billing-events": (_heard, response) => json(response, 200, { billing_events: [], next_cursor: null, has_more: false }) }, { now: () => clock });
    assert.equal((await media.poll(id, never)).state, "running");
    clock = 60_000;
    assert.deepEqual(await media.poll(id, never), { state: "succeeded" });
  });

  it("says nothing when the key may not read bills, or the bill is somebody else's", async () => {
    const closed = await open({ "/status": done, "/billing-events": (_heard, response) => json(response, 403, {}) });
    assert.deepEqual(await closed.media.poll(id, never), { state: "succeeded" });
    const other = await open({ "/status": done, "/billing-events": (_heard, response) => json(response, 200, { billing_events: [{ request_id: "other", cost_total: 9 }], has_more: false }) });
    assert.equal((await other.media.poll(id, never)).state, "running");
  });
});

describe("what fal is asked for", () => {
  it("costs what fal's own page says, in cents, rounded up", async () => {
    const { media } = await open();
    const price = (order: Order): Promise<number> => media.quote(order, never);
    assert.equal(await price(clip("A pot", { resolution: "720p", duration: 3 })), 48);
    assert.equal(await price(clip("A pot", { resolution: "4k" })), 275);
    assert.equal(await price(clip("A pot", { resolution: "4k", hdr: true })), 314);
    // 1,120, 1,680, 3,780 and 11,340 tokens for the picture, and 4,096 for thinking.
    assert.deepEqual(await Promise.all(["1K", "2K", "4K", "8K"].map((resolution) => price(drawing("A pot", { resolution })))), [8, 10, 17, 44]);
  });

  it("is never something the quote doesn't cover", async () => {
    const { media, heard } = await open();
    const bad: Order[] = [
      { ...clip(), recipe: { ...clip().recipe, model: "kling/v9" } }, { ...clip(), recipe: { ...clip().recipe, model: "constructor" } },
      clip("A pot", { duration: 31 }), clip("A pot", { duration: 4.5 }), clip("A pot", { duration: "5" }), clip("A pot", { resolution: "8K" }),
      clip("A pot", { resolution: "720p", hdr: true }), clip("A pot", { multi_prompt: [] }), clip("A pot", { start_image_url: "https://example.com/x.png" }),
      clip(" "), clip("A pot", {}, []), clip("A pot", {}, [start, start]), clip("A pot", {}, [start, { ...start, role: "video_url" }]),
      drawing("A pot", { num_images: 4 }), drawing("A pot", { enable_web_search: true }), { ...drawing(), references: [start] },
    ];
    for (const order of bad) {
      await assert.rejects(media.quote(order, never), NotSent, JSON.stringify(order.recipe));
      await assert.rejects(media.submit(order), NotSent, JSON.stringify(order.recipe));
    }
    for (const path of [join(folder, "missing.webp"), join(folder, "clip.mp4")]) await assert.rejects(media.submit(clip("A pot", {}, [{ ...start, path }])), NotSent);
    assert.equal(heard.length, 0);
  });
});

describe("whether fal may have the job", () => {
  for (const status of REFUSED) {
    it(`certainly doesn't after a ${status}`, async () => {
      const { media, heard } = await open({ [CLIP]: (one, response) => json(response, status, { detail: `Not with ${one.headers.authorization}` }) });
      const error = await failure(media.submit(clip()));
      assert(error instanceof NotSent);
      assert.match(error.message, /^fal\.ai .*\.$/);
      assert(!holdsSecret(inspect(error, { depth: null, showHidden: true })));
      assert.equal(heard.length, 1);
    });
  }

  it("certainly doesn't when nobody is there, or the key can't be one", async () => {
    const away = make(at(await nobodyThere()), { secret: SECRET }).media ?? assert.fail();
    await assert.rejects(away.submit(clip()), (error) => error instanceof NotSent && /can't be reached/.test(error.message));
    for (const secret of [undefined, "", "two\nlines"]) {
      const { media, heard } = await open({}, {}, secret === undefined ? {} : { secret });
      await assert.rejects(media.submit(clip()), (error) => error instanceof NotSent && !error.message.includes("lines"));
      assert.equal(heard.length, 0);
    }
  });

  const unclear: Record<string, Answer> = {
    ...UNCLEAR,
    "an answer nobody can read": (_heard, response) => void response.writeHead(200).end(`<html>${SECRET}`),
    "an answer without an id": (_heard, response) => json(response, 200, { status: "IN_QUEUE", key: SECRET }),
    "an id that isn't one": (_heard, response) => json(response, 200, { request_id: `../${SECRET}` }),
  };
  for (const [what, answer] of Object.entries(unclear)) {
    it(`isn't known after ${what}, and it asks only once`, async () => {
      const { media, heard } = await open({ [CLIP]: answer }, { submitMs: 300 });
      const error = await failure(media.submit(clip()));
      assert(error instanceof Error && !(error instanceof NotSent), inspect(error));
      assert(!holdsSecret(inspect(error, { depth: null, showHidden: true })));
      assert.equal(heard.length, 1);
    });
  }
});

describe("fal's file", () => {
  const id = `kling/v4/requests/${REQUEST}`;
  const bring = async (file: Answer, options: Options = {}, address?: string) => {
    const into = await mkdtemp(join(folder, "home-"));
    const fake = await open({ "/file": file, [`/requests/${REQUEST}`]: (_heard, response) => json(response, 200, { video: { url: address ?? `${fake.url}/file` } }) }, options);
    const error = await failure(fake.media.fetch(id, into, never));
    return { error: String(error), left: await readdir(into), heard: fake.heard };
  };
  const video = { "content-type": "video/mp4" };

  it("is refused when it is gone, too big, cut off or something else, and leaves nothing behind", async () => {
    const cases: [Answer, RegExp][] = [
      [(_heard, response) => void response.writeHead(404).end(), /answered 404/],
      [(_heard, response) => void response.writeHead(200, { ...video, "content-length": "11" }).end("12345678901"), /too big/],
      [(_heard, response) => (response.writeHead(200, video), response.write("123456"), void response.end("78901")), /too big/],
      [(_heard, response, request) => (response.writeHead(200, { ...video, "content-length": "9" }), void response.write("12", () => setTimeout(() => request.socket.destroy(), 20))), /terminated/],
      [(_heard, response) => void response.writeHead(200, { "content-type": "text/html" }).end("hello"), /kind of file/],
    ];
    for (const [file, says] of cases) {
      const { error, left } = await bring(file, { mostMadeBytes: 10 });
      assert.match(error, says);
      assert.deepEqual(left, []);
    }
  });

  it("only comes over https", async () => {
    for (const address of ["file:///etc/hosts", "http://example.com/clip.mp4", "nowhere"]) assert.match((await bring(() => undefined, {}, address)).error, /won't open/);
  });
});

describe("fal's key", () => {
  it("is tried for nothing", async () => {
    const { adapter, heard } = await open();
    assert.equal((await adapter.probe(never)).state, "ready");
    assert.deepEqual(heard.map(({ method, path }) => `${method} ${path}`), ["GET /v1/models/pricing"]);
    const wrong = await open({ "/pricing": (_heard, response) => json(response, 401, { error: { message: SECRET } }) });
    const { state, says } = await wrong.adapter.probe(never);
    assert.deepEqual([state, says], ["signIn", "fal.ai doesn't accept this API key."]);
    assert.equal((await make(at(wrong.url), {}).probe(never)).state, "signIn");
    assert.equal((await make(at(await nobodyThere()), { secret: SECRET }).probe(never)).state, "broken");
  });

  it("never goes anywhere without https, except on this machine", () => {
    for (const url of ["http://queue.fal.run", "http://127.0.0.1.example.com", "https://me:key@example.com"]) assert.throws(() => make(at(url), { secret: SECRET }), /won't send a key/, url);
    const elsewhere = { ...entry, http: { baseUrl: "https://queue.fal.run", dialect: { ...entry.http?.dialect, platformUrl: "http://api.fal.ai" } } };
    assert.throws(() => make(elsewhere, { secret: SECRET }), /won't send a key/);
  });
});
