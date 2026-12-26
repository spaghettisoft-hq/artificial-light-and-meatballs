// Kie AI's adapter against a fake of its queue. The answers have the shapes in Kie's documentation. No key, no money.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { inspect } from "node:util";
import { ffmpeg } from "../../../engines/tool.ts";
import make, { type Options } from "../src/providers/adapters/kie.ts";
import { NotSent, type Order, type Provider } from "../src/providers/provider.ts";
import { getProvider, listProviders, loadAdapter, verifyAdapterContract } from "../src/providers/registry.ts";
import type { Access, ProviderEntry } from "../src/providers/types.ts";
import { type Answer, fakeService, type Heard, holdsSecret, json, nobodyThere, REFUSED, SECRET, UNCLEAR } from "./fake-service.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-kie-"));
after(() => rm(folder, { recursive: true, force: true }));

/** Bytes that aren't text, so anything that touches them on the way shows. */
const BYTES = Buffer.from(Array.from({ length: 5000 }, (_, index) => (index * 7) % 256));
const file = async (name: string): Promise<string> => {
  const path = join(folder, name);
  await writeFile(path, BYTES);
  return path;
};
const [picture, jpeg, clip, mov, webm, voice] = [await file("start.webp"), await file("end.JPEG"), await file("walk.mp4"), await file("turn.mov"), await file("spin.webm"), await file("line.mp3")];
/** A clip that somebody can measure. */
const lasting = async (seconds: number): Promise<string> => {
  const path = join(folder, `lasts-${seconds}.mp4`);
  await ffmpeg(["-f", "lavfi", "-i", `color=s=64x64:r=10:d=${seconds}`, "-pix_fmt", "yuv420p", path]);
  return path;
};
const sent = (mime: string): string => `data:${mime};base64,${BYTES.toString("base64")}`;

const never = new AbortController().signal;
const entry = getProvider("kie") ?? assert.fail();
const TASK = "dc1928bfcbc77cb6c85f3359a9c718b3";
const KLING = "kie/kling-4.0/keyframe-to-video";
const FOLLOWS = "kie/kling-4.0/reference-to-video";
const HAPPYWAN = "kie/happywan/video";
const FLUX = "kie/flux-2/pro";
const [CREDIT, CREATE, RECORD] = ["/api/v1/chat/credit", "/api/v1/jobs/createTask", "/api/v1/jobs/recordInfo"];

const at = (url: string): ProviderEntry => ({ ...entry, http: { ...entry.http, baseUrl: url } });
const as = (role: string, path = picture): Order["references"][number] => ({ assetId: `${role} ${path}`, path, role });
const order = (model = KLING, params: Order["recipe"]["params"] = {}, references: Order["references"] = [], prompt = "A pot"): Order => ({
  recipe: { provider: "kie", model, prompt, params: { roles: Object.fromEntries(references.map(({ assetId, role }) => [assetId, role])), ...params }, referenceAssetIds: references.map(({ assetId }) => assetId) },
  references,
});

const isPaid = ({ method }: Heard): boolean => method === "POST";
/** Kie answers 200 whatever happened, and says the rest in `code`. */
const says = (data: unknown, code = 200, msg = "success"): Answer => (_heard, response) => json(response, 200, { code, msg, data });

/** A Kie that takes every order and has the rest as given. */
async function start(routes: Readonly<Record<string, Answer>> = {}, options: Options = {}, access: Access = { secret: SECRET }) {
  const all: Readonly<Record<string, Answer>> = { [CREDIT]: says(100.5), [CREATE]: says({ taskId: TASK }), ...routes };
  const { url, heard } = await fakeService((one, response, request) => {
    const answer = all[one.path];
    if (answer) answer(one, response, request);
    else json(response, 404, {});
  });
  const adapter = make(at(url), access, options);
  const media: Provider = adapter.media ?? assert.fail();
  return { adapter, media, heard, url };
}
const failure = (work: Promise<unknown>): Promise<unknown> => work.then(() => assert.fail("It worked."), (error: unknown) => error);
const isClean = (what: unknown): void => assert(!holdsSecret(inspect(what, { depth: null, showHidden: true })), "it has the key in it");

it("keeps every adapter's promises, loaded the way the worker does", async () => {
  let spent = 0;
  const { url } = await fakeService((heard, response, request) => {
    if (!isPaid(heard)) return json(response, 200, { code: 200, msg: "success", data: 100 });
    if (heard.body.includes("[refuse]")) return json(response, 200, { code: 422, msg: `Not with ${heard.headers.authorization}`, data: null });
    spent += 1;
    request.socket.destroy();
  });
  const adapter = await loadAdapter(at(url), { secret: SECRET });
  const orders = { refused: order(FLUX, {}, [], "[refuse]"), lost: order(FOLLOWS, {}, [as("reference_video_urls", clip)], "[lost]") };
  assert.deepEqual(await verifyAdapterContract(entry, adapter, { spent: () => spent, secret: SECRET, orders }), []);
  assert.equal(spent, 1);
  assert.equal(entry.enabledByDefault, false, "until somebody tried it with a real key");
});

it("has names for its models that nobody else has", () => {
  const namesOf = ({ http, models }: ProviderEntry): string[] => [...Object.keys((http?.dialect?.endpoints ?? {}) as object), ...Object.values(models ?? {})];
  const others = new Set(listProviders().filter(({ id }) => id !== "kie").flatMap(namesOf));
  assert.deepEqual(namesOf(entry).filter((name) => others.has(name) || !name.startsWith("kie/")), []);
});

describe("Kie's key", () => {
  it("is tried for nothing", async () => {
    const { adapter, heard } = await start();
    const { state, says: words } = await adapter.probe(never);
    assert.deepEqual([state, words], ["ready", "Kie AI works."]);
    assert.deepEqual(heard.map(({ method, path, headers }) => [method, path, headers.authorization]), [["GET", CREDIT, `Bearer ${SECRET}`]]);
  });

  it("is refused by the status or by the code in a 200, and isn't repeated", async () => {
    const wrong: Answer[] = [says(null, 401, `Not ${SECRET}`), says(null, 403, `Not ${SECRET}`), ...[401, 403].map((status): Answer => (_heard, response) => json(response, status, { code: status, msg: `Not ${SECRET}` }))];
    for (const answer of wrong) {
      const standing = await (await start({ [CREDIT]: answer })).adapter.probe(never);
      assert.equal(standing.state, "signIn");
      isClean(standing);
    }
    const none = await start({}, {}, {});
    assert.equal((await none.adapter.probe(never)).state, "signIn");
    assert.equal(none.heard.length, 0);
  });

  it("can't be tried while Kie is away or makes no sense", async () => {
    assert.equal((await make(at(await nobodyThere()), { secret: SECRET }).probe(never)).state, "broken");
    for (const answer of [says(null, 500, SECRET), says(null), says("a lot"), says(-1), UNCLEAR["a dropped connection"] ?? assert.fail(), ((_heard, response) => void response.writeHead(200).end(`<html>${SECRET}`)) satisfies Answer]) {
      const standing = await (await start({ [CREDIT]: answer })).adapter.probe(never);
      assert.equal(standing.state, "broken");
      isClean(standing);
    }
  });

  it("never goes anywhere without https, except on this machine", () => {
    for (const url of ["http://api.kie.ai", "http://127.0.0.1.example.com", "https://me:key@example.com"]) assert.throws(() => make(at(url), { secret: SECRET }), /won't send a key/, url);
  });
});

it("says what is left, in hundredths of a credit", async () => {
  const { media, heard } = await start();
  assert.equal(await media.balance?.(never), 10_050);
  assert.deepEqual(heard.map(({ method, path }) => `${method} ${path}`), [`GET ${CREDIT}`]);
  for (const answer of [says(null), says(-5), says("12"), says(12, 500)]) await assert.rejects((await start({ [CREDIT]: answer })).media.balance?.(never) ?? assert.fail());
});

describe("what Kie is asked for", () => {
  it("costs what its entry says, in hundredths of a credit", async () => {
    const { media, heard } = await start();
    const prices: [string, Order["recipe"]["params"], number][] = [
      [KLING, {}, 8500], [KLING, { duration: 3, resolution: "720p" }, 3000], [KLING, { duration: 15 }, 25_500],
      [FOLLOWS, {}, 10_000], [FOLLOWS, { duration: 12, resolution: "720p" }, 14_400],
      [HAPPYWAN, {}, 10_000], [HAPPYWAN, { duration: 7, resolution: "1080p" }, 17_500],
      [FLUX, {}, 500], [FLUX, { resolution: "2K", aspect_ratio: "3:4" }, 700],
    ];
    for (const [model, params, cost] of prices) assert.equal(await media.quote(order(model, params), never), cost, `${model} ${JSON.stringify(params)}`);
    assert.equal(heard.length, 0, "a quote sends nothing");
  });

  it("costs the most that a clip to follow can add, where Kie charges for its length, and never less than Kie would", async () => {
    const { media, heard } = await start();
    const [short, longest, long] = [await lasting(1), await lasting(15), await lasting(16)];
    const follow = (model: string, ...paths: string[]) => order(model, {}, paths.map((path) => as("reference_video_urls", path)));
    assert.equal(await media.quote(follow(HAPPYWAN, short), never), 10_000 + 20 * 15 * 100);
    assert.equal(await media.quote(follow(HAPPYWAN, short, longest), never), 10_000 + 2 * 20 * 15 * 100);
    // A picture adds nothing, and neither does a clip where only the length of the take counts.
    assert.equal(await media.quote(order(HAPPYWAN, {}, [as("first_frame_url"), as("input_urls")]), never), 10_000);
    assert.equal(await media.quote(follow(FOLLOWS, long), never), 10_000);
    for (const [path, words] of [[long, /15 seconds at most/], [clip, /how long one of the clips is/]] as const) {
      await assert.rejects(media.quote(follow(HAPPYWAN, short, path), never), (error) => error instanceof NotSent && words.test(error.message));
      await assert.rejects(media.submit(follow(HAPPYWAN, short, path)), NotSent);
    }
    assert.equal(heard.length, 0);
  });

  it("is never something the quote doesn't cover", async () => {
    const { media, heard } = await start();
    const bad: Order[] = [
      order("kling/v4/image-to-video"), order("kling-4.0/keyframe-to-video"), order("constructor"), order(KLING, {}, [], " \n"),
      order(KLING, { duration: 2 }), order(KLING, { duration: 16 }), order(KLING, { duration: 4.5 }), order(KLING, { duration: "5" }), order(KLING, { resolution: "4k" }), order(KLING, { aspect_ratio: "2:1" }),
      order(KLING, { callBackUrl: "https://example.com" }), order(KLING, { first_frame_url: "https://example.com/x.png" }), order(FLUX, { duration: 5 }), order(FLUX, { num_images: 4 }),
      order(KLING, {}, [as("first_frame_url"), as("first_frame_url", jpeg)]), order(FOLLOWS, {}, Array.from({ length: 5 }, () => as("input_urls"))), order(FOLLOWS, {}, Array.from({ length: 3 }, () => as("reference_video_urls", clip))),
      order(KLING, {}, [as("start_image_url")]), order(KLING, {}, [as("reference_video_urls", clip)]), order(HAPPYWAN, {}, [as("last_frame_url")]), order(FLUX, {}, [as("reference_video_urls", clip)]), order(KLING, {}, [as("audio_urls", voice)]), order(KLING, {}, [as("constructor")]),
    ];
    for (const one of bad) {
      await assert.rejects(media.quote(one, never), NotSent, JSON.stringify(one));
      await assert.rejects(media.submit(one), NotSent, JSON.stringify(one));
    }
    assert.equal(heard.length, 0);
  });

  it("refuses a file that is the wrong kind, too big or gone before anything is sent", async () => {
    const { media, heard } = await start();
    const wrong = [as("reference_video_urls"), as("first_frame_url", clip), as("input_urls", clip), as("input_urls", voice), as("reference_video_urls", voice), as("first_frame_url", join(folder, "missing.png")), as("reference_video_urls", join(folder, "missing.mp4"))];
    for (const one of wrong) await assert.rejects(media.submit(order(FOLLOWS, {}, [one])), NotSent, JSON.stringify(one));
    await assert.rejects(media.submit(order(KLING, {}, [as("last_frame_url", mov)])), /needs a picture as last_frame_url/);
    assert.equal(heard.length, 0);
    // The two limits are apart, and exactly the most still goes.
    const images = await start({}, { mostImageBytes: BYTES.length - 1, mostVideoBytes: BYTES.length });
    await assert.rejects(images.media.submit(order(FOLLOWS, {}, [as("first_frame_url")])), (error) => error instanceof NotSent && /picture is too big/.test(error.message));
    assert.equal(images.heard.length, 0);
    assert.equal(await images.media.submit(order(FOLLOWS, {}, [as("reference_video_urls", clip)])), TASK);
    const videos = await start({}, { mostVideoBytes: BYTES.length - 1 });
    await assert.rejects(videos.media.submit(order(FOLLOWS, {}, [as("reference_video_urls", clip)])), (error) => error instanceof NotSent && /clip is too big/.test(error.message));
    assert.equal(videos.heard.length, 0);
  });
});

describe("a job at Kie, from its order to its file", () => {
  it("sends the model's own name, the settings that were quoted and every byte of the files, once", async () => {
    const { media, heard } = await start();
    const references = [as("first_frame_url"), as("input_urls"), as("input_urls", jpeg), as("reference_video_urls", mov), as("reference_video_urls", webm)];
    assert.equal(await media.submit(order(FOLLOWS, { duration: 7 }, references)), TASK);
    assert.equal(heard.length, 1);
    const [one] = heard;
    assert.deepEqual([one?.method, one?.path, one?.headers.authorization], ["POST", CREATE, `Bearer ${SECRET}`]);
    const body = JSON.parse(one?.body ?? "") as { input: { reference_video_urls: string[] } };
    assert.deepEqual(body, {
      model: "kling-4.0/reference-to-video",
      input: {
        prompt: "A pot", duration: 7, resolution: "1080p", aspect_ratio: "16:9",
        first_frame_url: sent("image/webp"),
        input_urls: [sent("image/webp"), sent("image/jpeg")], reference_video_urls: [sent("video/quicktime"), sent("video/webm")],
      },
    });
    assert(Buffer.from(body.input.reference_video_urls[0]?.split(",")[1] ?? "", "base64").equals(BYTES));
  });

  it("sends one file as a list where Kie wants a list, and nothing where there is none", async () => {
    const { media, heard } = await start();
    await media.submit(order(FOLLOWS, {}, [as("reference_video_urls", clip)]));
    await media.submit(order(FLUX));
    await media.submit(order(KLING, {}, [as("first_frame_url"), as("last_frame_url", jpeg)]));
    const [follows, flux, kling] = heard.map(({ body }) => JSON.parse(body) as { model: string; input: object });
    assert.deepEqual(follows, { model: "kling-4.0/reference-to-video", input: { prompt: "A pot", duration: 5, resolution: "1080p", aspect_ratio: "16:9", reference_video_urls: [sent("video/mp4")] } });
    assert.deepEqual(flux, { model: "flux-2/pro-image-to-image", input: { prompt: "A pot", aspect_ratio: "16:9", resolution: "1K" } });
    assert.deepEqual(kling, { model: "kling-4.0/keyframe-to-video", input: { prompt: "A pot", duration: 5, resolution: "1080p", aspect_ratio: "16:9", first_frame_url: sent("image/webp"), last_frame_url: sent("image/jpeg") } });
  });

  it("is followed to its end and brought home without the key", async () => {
    const cdn = await fakeService((_heard, response) => void response.writeHead(200, { "content-type": "video/mp4" }).end(BYTES));
    const done = { taskId: TASK, model: "kling-4.0/keyframe-to-video", state: "success", resultJson: JSON.stringify({ resultUrls: [`${cdn.url}/files/../../clip.mp4`] }), failMsg: "", costTime: 15, creditsConsumed: 28.5 };
    const states: object[] = ["waiting", "queuing", "generating", "processing"].map((state) => ({ taskId: TASK, state, resultJson: "", failMsg: null, creditsConsumed: 0 }));
    const { media, heard } = await start({ [RECORD]: (one, response, request) => says(states.shift() ?? done)(one, response, request) });
    const line = { state: "running", message: "In line at Kie AI" };
    const rendering = { state: "running", message: "Rendering at Kie AI" };
    for (const now of [line, line, rendering, rendering]) assert.deepEqual(await media.poll(TASK, never), now);
    assert.deepEqual(await media.poll(TASK, never), { state: "succeeded", chargedCenticredits: 2850 });
    assert(heard.every(({ method, path, query }) => method === "GET" && path === RECORD && query.get("taskId") === TASK));

    const made = await media.fetch(TASK, folder, never);
    assert.equal(dirname(made.path), folder);
    assert((await readFile(made.path)).equals(BYTES));
    assert.deepEqual([made.mime, made.rights, made.rightsNote], ["video/mp4", "cleared", "Made with Kling 4.0 on Kie AI."]);
    assert.equal(cdn.heard.length, 1);
    assert.equal(cdn.heard[0]?.headers.authorization, undefined);
    assert(!holdsSecret(JSON.stringify(cdn.heard)));
  });

  it("never opens an address that isn't a job's", async () => {
    const { media, heard } = await start();
    for (const id of ["", "../x", "a/b", "a?b", "a&taskId=b", `${TASK}\n`, "x".repeat(129)]) {
      await assert.rejects(media.poll(id, never), /isn't a job/, id);
      await assert.rejects(media.fetch(id, folder, never), /isn't a job/, id);
    }
    assert.equal(heard.length, 0);
  });

  it("is never said to be stopped, because Kie can't", async () => {
    const { media, heard } = await start();
    assert.equal(await media.cancel(TASK), false);
    assert.equal(heard.length, 0);
  });
});

describe("what Kie says about a job", () => {
  const poll = async (data: unknown, code?: number, msg?: string) => (await start({ [RECORD]: says(data, code, msg) })).media.poll(TASK, never);

  it("has the price only when its record does", async () => {
    for (const name of ["creditsConsumed", "consumeCredits", "costCredits", "creditCost"]) assert.deepEqual(await poll({ taskId: TASK, state: "success", [name]: 12.345 }), { state: "succeeded", chargedCenticredits: 1235 }, name);
    assert.deepEqual(await poll({ taskId: TASK, state: "success", creditsConsumed: 0 }), { state: "succeeded", chargedCenticredits: 0 });
    for (const cost of [undefined, null, -1, "12", {}]) {
      const now = await poll({ taskId: TASK, state: "success", creditsConsumed: cost, costTime: 15 });
      assert.deepEqual(now, { state: "succeeded" }, inspect(cost));
      assert(!("chargedCenticredits" in now));
    }
  });

  it("says why it failed, without the key", async () => {
    for (const state of ["fail", "failed"]) assert.deepEqual(await poll({ taskId: TASK, state, failCode: "500", failMsg: `The runner\nsaw ${SECRET}.`, creditsConsumed: 0 }), { state: "failed", why: "Kie AI couldn't finish this one: The runner saw ….", chargedCenticredits: 0 });
    assert.deepEqual(await poll({ taskId: TASK, state: "fail", failMsg: null }), { state: "failed", why: "Kie AI couldn't finish this one." });
  });

  it("gets no Happy Wan with a clip to follow and a first frame, and gets every prompt letter for letter", async () => {
    const { media, heard } = await start({ [CREATE]: (_heard, response) => json(response, 200, { code: 200, data: { taskId: TASK } }) });
    const both = order(HAPPYWAN, {}, [as("first_frame_url"), as("reference_video_urls", clip)]);
    await assert.rejects(media.quote(both, never), (error) => error instanceof NotSent && /can't do both/.test(error.message));
    await assert.rejects(media.submit(both), NotSent);
    assert.equal(heard.length, 0);
    await media.submit(order(KLING, {}, [], " The pot.\n"));
    assert.equal((JSON.parse(heard[0]?.body ?? "") as { input: { prompt: string } }).input.prompt, " The pot.\n");
  });

  it("says when it was the safety filter, by its code or its words, and what that cost", async () => {
    const ends: [object, string][] = [
      [{ failCode: "content_policy", failMsg: "Rejected." }, "content_policy"],
      [{ failCode: "422", failMsg: "Your prompt was flagged by our content moderation." }, "content_policy"],
      [{ failCode: "501", failMsg: "NSFW content was found." }, "nsfw"],
      [{ failMsg: "The input contains sensitive information." }, "safety_filter"],
    ];
    for (const [said, moderation] of ends) {
      const end = await poll({ taskId: TASK, state: "fail", creditsConsumed: 0, ...said });
      assert(end.state === "failed");
      assert.deepEqual([end.moderation, end.chargedCenticredits], [moderation, 0]);
      assert.match(end.why, /^Kie AI's safety filter turned this one down/);
    }
  });

  it("is never taken for an end when ALM can't read it", async () => {
    const odd: [unknown, number?, string?][] = [[{ taskId: TASK, state: "paused" }], [{ taskId: TASK }], [null], [{ taskId: "another", state: "success", creditsConsumed: 1 }], [null, 422, `recordInfo is null for ${SECRET}`], [null, 500, SECRET]];
    for (const [data, code, msg] of odd) {
      const error = await failure(poll(data, code, msg));
      assert(error instanceof Error && error.name === "Trouble", inspect(error));
      isClean(error);
    }
  });
});

describe("whether Kie may have the job", () => {
  const refusals: [string, Answer][] = [...REFUSED, 410, 430, 433, 455].flatMap((status): [string, Answer][] => [
    [`a ${status}`, (one, response) => json(response, status, { code: status, msg: `Not with ${one.headers.authorization}` })],
    [`a ${status} with a page`, (_heard, response) => void response.writeHead(status).end(`<html>${SECRET}`)],
    [`a 200 that says ${status}`, (one, response) => json(response, 200, { code: status, msg: `Not with ${one.headers.authorization}`, data: null })],
  ]);
  it("says that it was the safety filter when it doesn't take a job because of that", async () => {
    const said = { code: 422, msg: "The prompt violates our content policy.", data: null };
    const { media } = await start({ [CREATE]: (_heard, response) => json(response, 200, said) });
    const error = await failure(media.submit(order()));
    assert(error instanceof NotSent);
    assert.equal(error.moderation, "content_policy");
  });
  for (const [what, answer] of refusals) {
    it(`certainly doesn't after ${what}`, async () => {
      const { media, heard } = await start({ [CREATE]: answer });
      const error = await failure(media.submit(order()));
      assert(error instanceof NotSent, inspect(error));
      assert.match(error.message, /^Kie AI .*\.$/);
      isClean(error);
      assert.equal(heard.length, 1);
    });
  }

  it("certainly doesn't when nobody is there, or the key can't be one", async () => {
    const away = make(at(await nobodyThere()), { secret: SECRET }).media ?? assert.fail();
    await assert.rejects(away.submit(order()), (error) => error instanceof NotSent && /can't be reached/.test(error.message));
    for (const secret of [undefined, "", "two\nlines"]) {
      const { media, heard } = await start({}, {}, secret === undefined ? {} : { secret });
      await assert.rejects(media.submit(order()), (error) => error instanceof NotSent && !error.message.includes("lines"));
      assert.equal(heard.length, 0);
    }
  });

  const unclear: Record<string, Answer> = {
    ...UNCLEAR,
    ...Object.fromEntries([408, 409, 499, 500, 501, 505, 0].map((code) => [`a 200 that says ${code}`, says(null, code, `No, ${SECRET}.`)])),
    ...Object.fromEntries([406, 418, 460].flatMap((status): [string, Answer][] => [
      [`a ${status}, which nobody has explained`, (_heard, response) => json(response, status, { code: status, msg: `No, ${SECRET}.` })],
      [`a 200 that says ${status}, which nobody has explained`, says(null, status, "No.")],
    ])),
    "a refusal that names a job": says({ taskId: TASK }, 422, "No."),
    "a refusal that names a job outside of its data": (_heard, response) => json(response, 200, { code: 422, msg: "No.", taskId: TASK }),
    "a refusal that names a record": says({ recordId: 12 }, 400, "No."),
    "a refusal that names a job nobody could ask about": says({ taskId: `../${SECRET}` }, 422, "No."),
    "a refusal that names a job deep inside": says({ info: [{ task_id: 7 }] }, 422, "No."),
    "a refusal that names a job in JSON inside JSON": says(JSON.stringify({ taskId: TASK }), 422, "No."),
    "a 422 that names a job": (_heard, response) => json(response, 422, { code: 422, msg: "No.", data: { taskId: TASK } }),
    "a 422 that names a job and calls it fine": (_heard, response) => json(response, 422, { code: 200, msg: "success", data: { taskId: TASK } }),
    "a 422 that calls it fine": (_heard, response) => json(response, 422, { code: 200, msg: "success", data: null }),
    "a 422 with half an answer that names a job": (_heard, response) => void response.writeHead(422).end(`{"code":422,"data":{"taskId":"${TASK}`),
    "a 422 that breaks off": (_heard, response, request) => {
      response.writeHead(422, { "content-type": "application/json", "content-length": "1000" });
      response.write('{"code": 422, "data": {', () => setTimeout(() => request.socket.destroy(), 20));
    },
    "an answer nobody can read": (_heard, response) => void response.writeHead(200).end(`<html>${SECRET}`),
    "an answer without its envelope": (_heard, response) => json(response, 200, { taskId: TASK }),
    "an answer without an id": says({ key: SECRET }),
    "an answer with nothing": says(null),
    "an id that isn't one": says({ taskId: `../${SECRET}` }),
    "an id that is too long": says({ taskId: "x".repeat(129) }),
  };
  for (const [what, answer] of Object.entries(unclear)) {
    it(`isn't known after ${what}, and it asks only once`, async () => {
      const { media, heard } = await start({ [CREATE]: answer }, { submitMs: 300 });
      const error = await failure(media.submit(order()));
      assert(error instanceof Error && error.name === "Trouble" && !(error instanceof NotSent), inspect(error));
      isClean(error);
      assert.equal(heard.length, 1);
    });
  }
});

describe("Kie's file", () => {
  const video = { "content-type": "video/mp4" };
  const home = async (answer: Answer, resultOf: (url: string) => unknown = (url) => JSON.stringify({ resultUrls: [`${url}/file`] }), options: Options = {}, more: object = {}) => {
    const into = await mkdtemp(join(folder, "home-"));
    const fake = await start({ "/file": answer, "/file.png": answer, [RECORD]: (one, response, request) => says({ taskId: TASK, state: "success", resultJson: resultOf(fake.url), ...more })(one, response, request) }, options);
    return { into, heard: fake.heard, made: fake.media.fetch(TASK, into, never) };
  };

  it("is found whether the result is JSON or JSON in a string", async () => {
    const answer: Answer = (_heard, response) => void response.writeHead(200, { "content-type": "application/octet-stream" }).end(BYTES);
    for (const wrap of [(what: unknown) => what, JSON.stringify]) {
      const { made, heard, into } = await home(answer, (url) => wrap({ resultUrls: [`${url}/file.png`, `${url}/other.png`] }), {}, { model: "flux-2/pro-image-to-image" });
      const { path, mime, rightsNote } = await made;
      assert.deepEqual([path, mime, rightsNote], [join(into, "take.png"), "image/png", "Made with Flux 2 Pro on Kie AI."]);
      assert((await readFile(path)).equals(BYTES));
      assert.equal(heard.at(-1)?.headers.authorization, undefined);
    }
  });

  it("is refused when it is gone, too big, cut off or something else, and leaves nothing behind", async () => {
    const cases: [Answer, RegExp][] = [
      [(_heard, response) => void response.writeHead(404).end(), /answered 404/],
      [(_heard, response) => void response.writeHead(200, { ...video, "content-length": "11" }).end("12345678901"), /too big/],
      [(_heard, response) => (response.writeHead(200, video), response.write("123456"), void response.end("78901")), /too big/],
      [(_heard, response, request) => (response.writeHead(200, { ...video, "content-length": "9" }), void response.write("12", () => setTimeout(() => request.socket.destroy(), 20))), /terminated/],
      [(_heard, response) => void response.writeHead(200, { "content-type": "text/html" }).end("hello"), /kind of file/],
      [(_heard, response) => void response.writeHead(200, { "content-type": "application/octet-stream" }).end("hello"), /kind of file/],
    ];
    for (const [answer, words] of cases) {
      const { made, into } = await home(answer, undefined, { mostMadeBytes: 10 });
      assert.match(String(await failure(made)), words);
      assert.deepEqual(await readdir(into), []);
    }
    const page = await home((_heard, response) => void response.writeHead(200, { "content-type": "text/html" }).end("hello"), (url) => ({ resultUrls: [`${url}/file.png`] }));
    assert.match(String(await failure(page.made)), /kind of file/, "a page isn't a picture, whatever it is called");
  });

  it("only comes over https", async () => {
    for (const address of ["file:///etc/hosts", "http://example.com/clip.mp4", "ftp://127.0.0.1/clip.mp4", "nowhere"]) assert.match(String(await failure((await home(() => undefined, () => ({ resultUrls: [address] }))).made)), /won't open/, address);
  });

  it("is followed to where Kie sends ALM on, without the key, and never to an address ALM wouldn't open", async () => {
    const file: Answer = (_heard, response) => void response.writeHead(200, video).end(BYTES);
    const on = (location: string, status = 302): Answer => (_heard, response) => void response.writeHead(status, { location }).end();
    const cdn = await fakeService((one, response, request) => (one.path === "/there" ? file : on("/there", 307))(one, response, request));
    const moved = await home(on(`${cdn.url}/here`));
    assert((await readFile((await moved.made).path)).equals(BYTES));
    assert.deepEqual(cdn.heard.map(({ path, headers }) => [path, headers.authorization]), [["/here", undefined], ["/there", undefined]]);
    assert.equal(moved.heard.at(-1)?.headers.authorization, undefined);

    // This one isn't on this machine by its name, and answers all the same. It is never asked.
    const away = await fakeService(file);
    const { port } = new URL(away.url);
    for (const location of [`http://127.0.0.2:${port}/file`, `http://0.0.0.0:${port}/file`, "file:///etc/hosts", "http://"]) {
      const { made, into } = await home(on(location));
      assert.match(String(await failure(made)), /won't open/, location);
      assert.deepEqual(await readdir(into), []);
    }
    assert.equal(away.heard.length, 0);
    assert.match(String(await failure((await home((_heard, response) => void response.writeHead(302).end())).made)), /won't open/);
    const round = await home(on("/file"));
    assert.match(String(await failure(round.made)), /somewhere else/);
    assert.equal(round.heard.filter(({ path }) => path === "/file").length, 6, "the first and five more");
  });

  it("has to be there", async () => {
    for (const result of [null, "", "{", "[]", { resultUrls: [] }, '{"resultObject":{}}']) assert.match(String(await failure((await home(() => undefined, () => result)).made)), /without a file/, inspect(result));
    assert.match(String(await failure((await home(() => undefined, undefined, {}, { state: "generating" })).made)), /hasn't finished/);
  });
});
