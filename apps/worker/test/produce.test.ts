// From one yes to a first cut, against the real API, with a provider and agents that cost nothing.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { ffmpeg } from "../../../engines/tool.ts";
import { type DataOf, type EntityOf, newId, parseEntities, type QuoteRequest, type Recipe, syncResponse } from "../../web/src/protocol/index.ts";
import { byName } from "../src/providers/index.ts";
import { until } from "./fake-api.ts";
import { fakeAgents } from "./fake-agents.ts";
import { fakeProvider, submissions } from "./fake-provider.ts";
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
  assert.deepEqual(second?.data.critic, { why: "Her hand has six fingers.", betterTakeId: first?.id, untilMs: 1000, isWrong: true });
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
