// From one yes to a first cut, against the real API, with a provider and agents that cost nothing.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { ffmpeg } from "../../../engines/tool.ts";
import { type DataOf, type EntityOf, newId, parseEntities, previsMark, type PrevisSpec, type QuoteRequest, type Recipe, syncResponse } from "../../web/src/protocol/index.ts";
import { byName } from "../src/providers/index.ts";
import { until } from "./fake-api.ts";
import { fakeAgents } from "./fake-agents.ts";
import { fakeProvider, submissions } from "./fake-provider.ts";
import { paint } from "./set.ts";
import { openStudio } from "./studio.ts";

const records = await mkdtemp(join(tmpdir(), "alm-records-"));
after(() => rm(records, { recursive: true, force: true }));
/** What a take waits for before its files are looked at, as it does for a provider that needs some room. */
let room = Promise.resolve();
const { api, at, http, library, projectId, create, patch, upload, derived, run } = await openStudio(byName([{ ...fakeProvider({ folder: records }), ready: () => room }]));
const agents = await fakeAgents(at("agents"));

async function ask(path: string, body: object): Promise<void> {
  const response = await fetch(api + path, { method: "POST", headers: { "x-alm": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
  assert(response.ok, await response.text());
}
const everything = async () => {
  const both = await Promise.all(["scope=studio&since=1", `scope=project&project=${projectId}`].map((scope) => http.json(syncResponse, `/api/sync?${scope}`)));
  const all = new Map(parseEntities(both.flatMap(({ entities }) => entities)).map((one) => [one.id, one]));
  return [...all.values()].filter(({ deleted }) => !deleted);
};
const jobs = async (isIt: (data: DataOf<"job">) => boolean) => (await everything()).flatMap((one) => (one.kind === "job" && isIt(one.data) ? [one] : []));
const recipe = (prompt: string): Recipe => ({ provider: "higgsfield", model: "kling4_0", prompt, params: { duration: 1 }, referenceAssetIds: [] });

async function newShot(order: string, line: string): Promise<EntityOf<"shot">> {
  const sceneId = newId();
  await create("scene", { order, title: line, status: "approved", action: "A kitchen", sound: "" }, sceneId);
  return create("shot", { sceneId, order: "a0", beatIds: [], title: line, camera: "Wide", prompt: "", characterIds: [], params: {}, frames: 24 });
}

/** His one press, and what the studio does until that is over. */
async function shoot(items: QuoteRequest["items"]): Promise<DataOf<"job">> {
  const [quoteId, id] = [newId(), newId()];
  await ask("/api/quotes", { id: quoteId, projectId, items });
  const prices = await until(async () => (await jobs(({ type, status }) => type === "quote" && status === "succeeded")).find((job) => job.id === quoteId)?.data.result, "a price");
  assert.equal(prices.balanceCenticredits, 125_000);
  const cap = (prices.centicredits as number[]).reduce((sum, price) => sum + price, 0);
  await ask("/api/approvals", { id, quoteId, capCenticredits: cap, reason: "All of it" });
  await ask(`/api/approvals/${id}/decide`, { decision: "approved" });
  const [done] = await until(async () => {
    const all = await jobs(({ type, input, status }) => type === "produce" && input.approvalId === id && (status === "succeeded" || status === "failed"));
    return all.length > 0 && all;
  }, "the shoot to be over", 200_000);
  assert(done);
  return done.data;
}

const takesOf = async (shotId: string) => (await everything()).flatMap((one) => (one.kind === "take" && one.data.shotId === shotId ? [one] : [])).sort((a, b) => a.data.number - b.data.number);

const pot = await newShot("a0", "The pot");
const lid = await newShot("a1", "The lid");
const spoon = await newShot("a2", "The spoon");

it("says which shots are worth a second take, and never more than it may", async () => {
  await agents.play([{ say: { again: [{ shot: 2, why: "the look after the punchline" }, { shot: 1, why: "why not" }] } }]);
  const plan = await run("produce", { ask: "plan" });
  assert.deepEqual(plan.result, { takes: [{ shotId: lid.id, takes: 2, why: "the look after the punchline" }] }, plan.error);
});

it("makes no cut of one shot while the others are still to come", async () => {
  await agents.play([{ say: { takes: [{ take: 1, isRight: true, what: "Fine.", until: "0:00:23" }], best: 1, why: "Fine." } }]);
  const done = await shoot([{ shotId: spoon.id, recipe: recipe("Only the spoon") }]);
  assert.deepEqual([done.status, done.result], ["succeeded", {}], done.error);
  assert.deepEqual((await takesOf(spoon.id)).map(({ data }) => data.critic?.why), ["Fine."]);
});

it("goes from one yes to a cut with the better take in it, and tries what failed once more", async () => {
  await agents.play([{ say: { takes: [{ take: 1, isRight: true, what: "She looks up in time.", until: "0:00:23" }, { take: 2, isRight: false, what: "Her hand has six fingers.", until: "0:00:23" }], best: 1, why: "Her look lands." } }]);
  const done = await shoot([{ shotId: pot.id, recipe: recipe("The pot, once") }, { shotId: pot.id, recipe: recipe("The pot, twice") }, { shotId: lid.id, recipe: recipe("The lid [refund]") }]);
  assert.equal(done.status, "succeeded", done.error);

  const [first, second] = await takesOf(pot.id);
  assert.deepEqual(first?.data.critic, { why: "Her look lands.", untilMs: 1000 });
  assert.deepEqual(second?.data.critic, { why: "Her hand has six fingers.", betterTakeId: first?.id, untilMs: 1000, isWrong: true, fix: "regenerate" });
  const [asked] = await agents.requests();
  assert.equal(asked?.pictures, 2, "one sheet for each take");

  // The provider gave the credits back, so there was room for one more try, and only one.
  assert.equal(await submissions(records, "The lid"), 2);
  assert.deepEqual((await takesOf(lid.id)).map(({ data }) => data.status), ["failed", "failed"]);

  const cut = await library.find("cut", String(done.result?.cutId), projectId);
  assert.deepEqual(cut?.data.sections.flatMap((section) => (section.type === "clip" ? [section.assetId] : [])), [first?.data.assetId, (await takesOf(spoon.id))[0]?.data.assetId]);
  const project = await library.find("project", projectId, null);
  assert.deepEqual([project?.data.mainCutId, project?.data.stage], [cut?.id, "cut"]);
});

it("never sends one again whose charge is unclear, keeps his cut, and does without a critic", async () => {
  await agents.play([{ fail: "Nobody is there." }]);
  const done = await shoot([{ shotId: lid.id, recipe: recipe("The spoon [lost]") }, { shotId: pot.id, recipe: recipe("The pot again") }]);
  assert.deepEqual([done.status, done.result], ["succeeded", {}], done.error);
  assert.equal(await submissions(records, "The spoon"), 1);
  assert.equal((await takesOf(pot.id)).at(-1)?.data.critic, undefined);
  assert.equal((await everything()).filter(({ kind }) => kind === "cut").length, 1);
});

it("never sends again what a filter turned down, and somebody else only gets it with a price and a yes of its own", async () => {
  const [oven, sink] = [await newShot("a4", "The oven"), await newShot("a5", "The sink")];
  await agents.play([{ fail: "Nobody is there." }]);
  // The cap has room for both of them once more.
  const done = await shoot([{ shotId: oven.id, recipe: recipe("The oven [refuse]") }, { shotId: sink.id, recipe: recipe("The sink [nsfw]") }]);
  assert.equal(done.status, "succeeded", done.error);
  assert.deepEqual([await submissions(records, "The oven"), await submissions(records, "The sink")], [0, 1]);
  const tried = async (shotId: string) => (await jobs(({ type, input }) => type === "generate" && input.shotId === shotId)).map(({ data: { status, paid } }) => [status, paid?.state, paid?.moderation, paid?.chargedCenticredits]);
  assert.deepEqual(await tried(oven.id), [["failed", "failed", "content_policy", 0]]);
  assert.deepEqual(await tried(sink.id), [["failed", "refunded", "nsfw", 0]]);
  const [blocked] = await takesOf(sink.id);
  assert.deepEqual([blocked?.data.status, blocked?.data.reason], ["failed", "The content filter refused this one. It gave the credits back."]);
  assert.equal((await jobs(({ type, input }) => type === "quote" && JSON.stringify(input).includes(sink.id))).length, 1, "nobody even asked for another price");

  // Another model has a price of its own, and the yes from before doesn't buy it.
  const [yes] = (await everything()).filter((one) => one.kind === "approval" && one.data.shotIds.includes(sink.id));
  assert(yes?.kind === "approval" && yes.data.status === "approved");
  assert.equal(yes.data.spentCenticredits, 0);
  const quoteId = newId();
  const other = { ...recipe("The sink, calmly"), model: "seedance_2_5" };
  await ask("/api/quotes", { id: quoteId, projectId, items: [{ shotId: sink.id, recipe: other }] });
  await until(async () => (await jobs(({ type, status }) => type === "quote" && status === "succeeded")).some(({ id }) => id === quoteId), "a price for somebody else");
  await assert.rejects(ask(`/api/approvals/${yes.id}/jobs`, { quoteId }), /needs a new yes from the director/);
  assert.equal(await submissions(records, "The sink, calmly"), 0);
  const again = await shoot([{ shotId: sink.id, recipe: other }]);
  assert.equal(again.status, "succeeded", again.error);
  assert.equal(await submissions(records, "The sink, calmly"), 1);
  assert.deepEqual((await takesOf(sink.id)).map(({ data }) => data.status), ["failed", "ready"]);
});

it("measures every take here, and only offers what would put it right", async () => {
  const door = await create("shot", { sceneId: (await newShot("a6", "The door")).data.sceneId, order: "a1", beatIds: [], title: "The door", camera: "Wide", prompt: "", characterIds: [], params: {}, frames: 96 });
  // It is asked for as long as the shot, and comes back after a second.
  const short: Recipe = { ...recipe("The door"), params: { duration: 1 } };
  await agents.play([{ say: { takes: [{ take: 1, isRight: true, what: "She comes in on time.", until: "0:00:23", fix: "postfx", fixNote: "The lamp flickers.", from: "0:00:06", to: "0:00:11" }], best: 1, why: "She comes in on time." } }]);
  await shoot([{ shotId: door.id, recipe: short }]);
  const [good] = await takesOf(door.id);
  assert.deepEqual(good?.data.critic, { why: "She comes in on time.", untilMs: 1000, fix: "postfx", fixNote: "The lamp flickers.", frames: [6, 12] });
  const before = JSON.stringify(good?.data.recipe);

  // The provider gave less than what was paid for. Nobody has to look to know that, and nobody can talk it away.
  const long: Recipe = { ...recipe("The door, all of it [short]"), params: { duration: 4 } };
  await agents.play([{ say: { takes: [{ take: 1, isRight: true, what: "Fine.", until: "" }, { take: 2, isRight: true, what: "Finer.", until: "" }], best: 2, why: "The light." } }]);
  await shoot([{ shotId: door.id, recipe: long }]);
  const [first, second] = await takesOf(door.id);
  assert.deepEqual(second?.data.critic, { why: "It is 1.0 seconds long, and the shot needs 4.0.", betterTakeId: first?.id, isWrong: true, fix: "regenerate" });
  assert.deepEqual(first?.data.critic, { why: "Fine." });
  assert.equal(JSON.stringify(first?.data.recipe), before, "the take itself is as it was");
  const [asked] = await agents.requests();
  assert.match(JSON.stringify(asked), /Take 2: It is 1\.0 seconds long/);

  // And when nobody is there to look, what was measured is said all the same.
  await agents.play([{ fail: "Nobody is there." }]);
  await shoot([{ shotId: door.id, recipe: { ...long, prompt: "The door once more [short]" } }]);
  assert.deepEqual((await takesOf(door.id)).at(-1)?.data.critic, { why: "It is 1.0 seconds long, and the shot needs 4.0.", betterTakeId: first?.id, isWrong: true, fix: "regenerate" });
  assert.equal((await jobs(({ type }) => type === "postfx")).length, 0, "nothing starts by itself");
});

it("holds a take against the shot in 3D that it was to follow: the very file goes out, and a camera that stands still is seen", async () => {
  const spec: PrevisSpec = { version: 1, shot: { width: 640, height: 360, fps: 24, frames: 24, framing: { size: "WS", move: "dollyTrack" } }, assets: [] };
  const staged = at("staged.mp4");
  await ffmpeg(["-f", "lavfi", "-i", "mandelbrot=s=1600x900:r=24:end_scale=0.8:start_scale=0.8", "-vf", "trim=end_frame=1,loop=loop=-1:size=1,setpts=N/24/TB,crop=640:360:x='n*30':y=200", "-t", "1", "-pix_fmt", "yuv420p", staged]);
  const clip = await derived(await upload(staged, { mime: "video/mp4", origin: "render" }));
  const keyframe = await derived(await upload(await paint(at("frame.png"), "testsrc=s=640x360"), { mime: "image/png", origin: "render" }));
  const drawing = await derived(await upload(await paint(at("still.png")), { mime: "image/png" }));
  assert.notEqual(clip.data.derived.proxy, clip.data.sha256);
  const hall = await newShot("a7", "The track");
  const scene = await library.find("scene", hall.data.sceneId, projectId);
  assert(scene);
  // His own yes to the scene doesn't lock what was there before it.
  await patch(scene, { status: "revise" });
  const open = await library.find("scene", scene.id, projectId);
  assert(open);
  await patch(open, { previs: { mode: "keyframe", spec, assetId: clip.id, keyframeAssetIds: [keyframe.id], keyframeFrames: [0], mark: previsMark(spec) } });
  const beat = await create("beat", { sceneId: scene.id, order: "a0", line: "", action: "The camera goes along", advance: { type: "frames", frames: 24 }, gapFrames: 0, frameAssetId: drawing.id, alternates: [] });
  await patch(hall, { beatIds: [beat.id] });

  await agents.play([{ say: { takes: [{ take: 1, isRight: true, what: "It looks like the drawing.", until: "" }], best: 1, why: "It looks like the drawing." } }]);
  const wanted: Recipe = { ...recipe("Follow @video1. It looks like @image1 [still]"), params: { duration: 1, mode: "reference-to-video", roles: { [drawing.id]: "image_references", [clip.id]: "video_references" } }, referenceAssetIds: [drawing.id, clip.id] };
  const done = await shoot([{ shotId: hall.id, recipe: wanted }]);
  assert.equal(done.status, "succeeded", done.error);
  const [job] = await jobs(({ type, input }) => type === "generate" && input.shotId === hall.id);
  assert.deepEqual(job?.data.input.referenceHashes, { [drawing.id]: drawing.data.derived.proxy, [clip.id]: clip.data.sha256 }, "the render itself and no copy of it");
  const [take] = await takesOf(hall.id);
  assert.deepEqual(take?.data.critic, { why: "The camera moves in the 3D staging, and here it stands still.", isWrong: true, fix: "regenerate" });
  const [asked] = await agents.requests();
  assert.equal(asked?.pictures, 3, "the drawing, the frame in 3D, and the take");
});

it("never tries again by itself when a clip turned silent after the yes", async () => {
  const path = at("walk.mp4");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc=s=640x360:r=24:d=1", "-f", "lavfi", "-i", "sine=d=1", "-pix_fmt", "yuv420p", "-c:a", "aac", path]);
  const clip = await derived(await upload(path, { mime: "video/mp4" }));
  const hall = await newShot("a3", "The hall");
  let open = (): void => undefined;
  room = new Promise((resolve) => (open = resolve));
  const paths: string[] = [];
  const really = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (init?.method === "POST") paths.push(new URL(String(input)).pathname);
    return really(input, init);
  };
  try {
    const wanted: Recipe = { ...recipe("Walk like this"), params: { duration: 1, roles: { [clip.id]: "video_references" } }, referenceAssetIds: [clip.id] };
    const shooting = shoot([{ shotId: hall.id, recipe: wanted }]);
    const [job] = await until(async () => {
      const all = await jobs(({ type, input, status }) => type === "generate" && input.shotId === hall.id && status === "running");
      return all.length > 0 && all;
    }, "the take to be under way");
    assert.deepEqual(job?.data.input.referenceHashes, { [clip.id]: clip.data.sha256 });
    // From here on only the studio asks for anything.
    const [quotes, more] = [/^\/api\/quotes$/, /^\/api\/approvals\/[^/]+\/jobs$/].map((one) => () => paths.filter((path) => one.test(path)).length);
    assert.equal(quotes?.(), 1, "his own");
    await patch(clip, { silentOnly: true });
    open();
    const done = await shooting;
    assert.deepEqual([done.status, done.result], ["succeeded", {}], done.error);
    const all = await jobs(({ type, input }) => type === "generate" && input.shotId === hall.id);
    assert.deepEqual(all.map(({ data: { status, paid } }) => [status, paid?.state, paid?.chargedCenticredits, paid?.referenceChanged]), [["failed", "failed", 0, true]]);
    assert.deepEqual([quotes?.(), more?.()], [1, 0]);
    assert.equal(await submissions(records, "Walk like this"), 0);
  } finally {
    open();
    globalThis.fetch = really;
  }
});
