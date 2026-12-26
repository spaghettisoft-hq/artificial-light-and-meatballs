import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ffmpeg } from "../../../engines/tool.ts";
import { type DataOf, newId, parseEntities, type QuoteRequest, type Recipe, syncResponse } from "../../web/src/protocol/index.ts";
import { byName } from "../src/providers/index.ts";
import type { Order } from "../src/providers/provider.ts";
import { until } from "./fake-api.ts";
import { fakeProvider, type Moment, submissions } from "./fake-provider.ts";
import { quietly } from "./quiet.ts";
import { openStudio } from "./studio.ts";

const records = await mkdtemp(join(tmpdir(), "alm-records-"));
after(() => rm(records, { recursive: true, force: true }));
/** How many jobs the provider had at once. */
let most = 0;
const provider = fakeProvider({ folder: records });
/** The SHA-256 of each file it was sent, by the words of the job: for a price, and for a take. */
const heard = { quote: new Map<string, string[]>(), submit: new Map<string, string[]>() };
const hashesOf = (order: Order): Promise<string[]> => Promise.all(order.references.map(async ({ path }) => createHash("sha256").update(await readFile(path)).digest("hex")));
const watched = { ...provider, quote: async (...args: Parameters<typeof provider.quote>) => {
  heard.quote.set(args[0].recipe.prompt, await hashesOf(args[0]));
  return provider.quote(...args);
}, submit: async (order: Order) => {
  heard.submit.set(order.recipe.prompt, await hashesOf(order));
  return provider.submit(order);
}, poll: async (...args: Parameters<typeof provider.poll>) => {
  busy.add(args[0]);
  most = Math.max(most, busy.size);
  const now = await provider.poll(...args);
  if (now.state !== "running") busy.delete(args[0]);
  return now;
} };
const busy = new Set<string>();
// Without `produce`, which would try a refunded take again in the middle of a later test.
const { api, sessionFile, at, http, library, projectId, change, patch, create, upload, derived, worker } = await openStudio(byName([watched]), "produce=0");

const sceneId = newId();
await create("scene", { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" }, sceneId);
/** One for each buy, because nothing is bought again for a shot while an earlier charge is unclear. */
const newShot = () => create("shot", { sceneId, order: "a0", beatIds: [], title: "Pot boils over", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });

type Job = { id: string } & DataOf<"job">;

/** As the director's own page calls it, with no agent's name. */
async function ask(path: string, body: object): Promise<void> {
  const response = await fetch(api + path, { method: "POST", headers: { "x-alm": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
  assert(response.ok, await response.text());
}
const jobs = async (approval: string): Promise<Job[]> => {
  const { entities } = await http.json(syncResponse, "/api/sync?scope=studio&since=1");
  return parseEntities(entities).flatMap((one) => (one.kind === "job" && one.data.paid?.approvalId === approval ? [{ id: one.id, ...one.data }] : []));
};
const takeOf = (job: Job) => library.find("take", String(job.input.takeId), projectId);
const recipe = (prompt: string, more: Partial<Recipe> = {}): Recipe => ({
  provider: "higgsfield", model: "kling4_0", prompt, params: { duration: 1 }, referenceAssetIds: [], ...more,
});

const approve = async (one: Recipe, shotId?: string): Promise<string> => approveItems([{ shotId: shotId ?? (await newShot()).id, recipe: one }]);

/** Quotes, asks and approves, the way the page does. */
async function approveItems(items: QuoteRequest["items"]): Promise<string> {
  const { quoteId, cap } = await priced(items);
  return decided(quoteId, cap);
}

async function priced(items: QuoteRequest["items"]): Promise<{ quoteId: string; cap: number }> {
  const quoteId = newId();
  await ask("/api/quotes", { id: quoteId, projectId, items });
  const prices = await until(async () => {
    const { entities } = await http.json(syncResponse, "/api/sync?scope=studio&since=1");
    const job = parseEntities(entities).find((one) => one.id === quoteId);
    if (job?.kind !== "job") return false;
    assert.notEqual(job.data.status, "failed", job.data.error);
    return job.data.status === "succeeded" && (job.data.result?.centicredits as number[]);
  }, "a price", 200_000);
  return { quoteId, cap: prices.reduce((sum, price) => sum + price, 0) };
}

async function decided(quoteId: string, cap: number): Promise<string> {
  const id = newId();
  await ask("/api/approvals", { id, quoteId, capCenticredits: cap, reason: "A test" });
  await ask(`/api/approvals/${id}/decide`, { decision: "approved" });
  return id;
}
const settled = (approval: string, ms?: number): Promise<Job[]> =>
  until(async () => {
    const all = await jobs(approval);
    return all.length > 0 && all.every(({ status }) => status !== "queued" && status !== "running") && all;
  }, "the takes", ms);

it("turns an approval into a take in the film, with what it cost and where it came from", async () => {
  const photo = at("photo.png");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc=s=640x360", "-frames:v", "1", photo]);
  const picture = await upload(photo, { mime: "image/png", rights: "temp" });
  const [job] = await settled(await approve(recipe("The lid rattles", { referenceAssetIds: [picture], params: { duration: 1, roles: { [picture]: "start_image" } } })));
  assert(job);
  assert.deepEqual([job.paid?.state, job.paid?.chargedCenticredits], ["succeeded", 150]);
  const take = await takeOf(job);
  assert.equal(take?.data.status, "ready");
  const asset = await derived(take?.data.assetId ?? "");
  assert.deepEqual([asset.data.origin, asset.data.media, asset.data.frames, asset.projectId], ["generated", "video", 24, projectId]);
  assert.equal(asset.data.rights, "unknown", "nobody has confirmed the provider's terms");
  assert.match(asset.data.rightsNote ?? "", /kling4_0.*Nobody has confirmed/);
  assert.equal(asset.data.name, "Pot boils over, take 1.mp4");
});

it("says a line in a paid voice, beside a take under the same approval", async () => {
  const line = "The water knows.";
  const beat = await create("beat", { sceneId, order: "a0", line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
  const id = await approveItems([{ beatId: beat.id, recipe: recipe(line, { model: "some_voice" }) }, { shotId: (await newShot()).id, recipe: recipe("Steam") }]);
  const all = await settled(id);
  assert.deepEqual(all.map(({ paid }) => paid?.state), ["succeeded", "succeeded"]);
  const voiced = await library.find("beat", beat.id, projectId);
  const asset = await library.find("asset", voiced?.data.voiceAssetId ?? "", null);
  assert(asset);
  // Both are in the works together, and either can be back first.
  assert.deepEqual(all.find(({ input }) => input.beatId === beat.id)?.result, { assetId: asset.id });
  assert.deepEqual([asset.data.name, asset.data.origin, asset.data.rights], ["The water knows.mp3", "generated", "unknown"]);
  assert(Math.abs((asset.data.durationMs ?? 0) - 1000) < 100, `it lasts ${asset.data.durationMs} ms`);
});

it("ends every bad day in plain words, and never pays twice", async () => {
  const endings: Record<string, { state: string; take: string; charged: number | undefined; words: RegExp; moderation?: string }> = {
    refuse: { state: "failed", take: "failed", charged: 0, words: /Change the prompt/, moderation: "content_policy" },
    nsfw: { state: "refunded", take: "failed", charged: 0, words: /filter refused this one/, moderation: "nsfw" },
    refund: { state: "refunded", take: "failed", charged: 0, words: /gave the credits back/ },
    fail: { state: "failed", take: "failed", charged: 150, words: /kept the credits/ },
    lost: { state: "unknown", take: "waiting", charged: undefined, words: /answer got lost/ },
    uncertain: { state: "unknown", take: "waiting", charged: undefined, words: /kept in the library, but the provider's records don't show for certain what it cost/ },
  };
  await Promise.all(
    Object.entries(endings).map(async ([mood, want]) => {
      const [job] = await settled(await approve(recipe(`A plate [${mood}]`)));
      assert(job);
      assert.equal(job.paid?.state, want.state, mood);
      assert.equal(job.paid?.chargedCenticredits, want.charged, mood);
      assert.equal(job.paid?.moderation, want.moderation, mood);
      assert.match(job.error ?? "", want.words);
      assert.equal((await takeOf(job))?.data.status, want.take, mood);
      assert.equal(await submissions(records, `[${mood}]`), mood === "refuse" ? 0 : 1, mood);
    }),
  );
});

it("keeps the credits of a lost reply and goes on with the rest", async () => {
  const items = ["Two the same [lost] one", "Two the same, fine"].map(async (prompt) => ({ shotId: (await newShot()).id, recipe: recipe(prompt) }));
  const id = await approveItems(await Promise.all(items));
  const all = await settled(id);
  assert.deepEqual(all.map(({ paid }) => paid?.state).sort(), ["succeeded", "unknown"]);
  const approval = (await library.project(projectId)).find((one) => one.id === id);
  assert(approval?.kind === "approval");
  assert.deepEqual([approval.data.reservedCenticredits, approval.data.spentCenticredits], [150, 150]);
});

it("keeps a finished take when nobody can say what it cost", async () => {
  const [job] = await settled(await approve(recipe("A spoon [uncertain]")));
  assert(job);
  const take = await takeOf(job);
  assert.equal(take?.data.status, "waiting");
  assert.equal((await derived(take?.data.assetId ?? "")).data.media, "video");
  assert.match(job.error ?? "", /kept in the library/);
  await ask(`/api/jobs/${job.id}/settle`, { chargedCenticredits: 150 });
  const [after] = await jobs(job.paid?.approvalId ?? "");
  assert.deepEqual([after?.status, after?.paid?.state, after?.result?.assetId], ["succeeded", "succeeded", take?.data.assetId]);
  assert.equal((await takeOf(job))?.data.status, "ready");
});

it("keeps a take whose shot changed or went away, with the recipe it was made from", async () => {
  const gone = await create("shot", { sceneId, order: "a1", beatIds: [], title: "Soon gone", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
  const id = await approve({ ...recipe("A ladle in the rain [slow]") }, gone.id);
  // Before it is sent, a take of a shot that is gone isn't bought at all.
  await until(async () => (await jobs(id))[0]?.paid?.providerJobId, "the take to be sent");
  await patch(gone, { prompt: "Something else by now" });
  const now = await library.find("shot", gone.id, projectId);
  assert(now);
  await change("Delete the shot", [{ op: "delete", id: gone.id, baseRev: now.rev }]);
  const [job] = await settled(id);
  assert(job);
  const take = await takeOf(job);
  assert.equal(take?.data.status, "ready");
  assert.equal(take.data.recipe.prompt, "A ladle in the rain [slow]");
  const asset = await library.find("asset", take.data.assetId ?? "", null);
  assert.match(asset?.data.name ?? "", /^A ladle in the rain/, "a name he can find it by in the library");
});

describe("a clip to follow", () => {
  const clip = async (name: string, more: { silentOnly?: boolean } = {}) => {
    const path = at(name);
    const length = 1 + (++clips) / 10;
    await ffmpeg(["-f", "lavfi", "-i", `testsrc=s=1920x1080:r=24:d=${length}`, "-f", "lavfi", "-i", `sine=d=${length}`, "-pix_fmt", "yuv420p", "-c:a", "aac", path]);
    return derived(await upload(path, { mime: "video/mp4", projectId, ...more }));
  };
  let clips = 0;
  const follow = (prompt: string, ids: readonly string[]) => recipe(prompt, { params: { duration: 1, roles: Object.fromEntries(ids.map((id) => [id, "video_references"])) }, referenceAssetIds: [...ids] });

  it("goes out in full quality, and as the copy without sound when it is silent-only", async () => {
    const [loud, silent] = [await clip("loud.mp4"), await clip("silent.mp4", { silentOnly: true })];
    assert(loud.data.derived.proxy && loud.data.derived.proxy !== loud.data.sha256);
    const [job] = await settled(await approve(follow("Walk like this", [silent.id, loud.id])));
    assert.equal(job?.paid?.state, "succeeded");
    const wanted = [silent.data.derived.proxy, loud.data.sha256];
    assert.deepEqual(heard.quote.get("Walk like this"), wanted, "in their order");
    assert.deepEqual(heard.submit.get("Walk like this"), wanted);
    // What was priced is written on the job, and is what went out.
    assert.deepEqual(job.input.referenceHashes, { [silent.id]: silent.data.derived.proxy, [loud.id]: loud.data.sha256 });
  });

  it("isn't sent when the file on this disk was changed between the price and the yes", async () => {
    const loud = await clip("spoiled.mp4");
    const one = follow("Spoiled on the way", [loud.id]);
    const { quoteId } = await priced([{ shotId: (await newShot()).id, recipe: one }]);
    assert.deepEqual(heard.quote.get("Spoiled on the way"), [loud.data.sha256]);
    const names = (await readdir(at("work"), { recursive: true })).filter((name) => name.includes(loud.data.sha256) && !name.endsWith(".part"));
    assert(names.length > 0, "the worker has it");
    for (const name of names) await appendFile(join(at("work"), name), "somebody else's bytes");
    const [job] = await settled(await decided(quoteId, 150));
    assert.deepEqual([job?.status, job?.paid?.state, job?.paid?.chargedCenticredits, job?.paid?.referenceChanged], ["failed", "failed", 0, true]);
    assert.match(job?.error ?? "", /isn't on this disk the way it was stored, so nothing was sent/);
    assert.equal(heard.submit.has("Spoiled on the way"), false, "the provider was never called");
    assert.equal(await submissions(records, "Spoiled on the way"), 0);
  });

  it("isn't sent, and costs nothing, when it turned silent after the yes", async () => {
    const loud = await clip("later.mp4");
    // Three slow ones fill the provider, so the take has its yes and still waits here.
    const slow = await Promise.all([1, 2, 3].map((n) => approve(recipe(`In the way ${n} [slow]`))));
    const id = await approve(follow("Too late", [loud.id]));
    assert.deepEqual(heard.quote.get("Too late"), [loud.data.sha256]);
    const now = await library.find("asset", loud.id, null);
    assert(now);
    await patch(now, { silentOnly: true });
    const [job] = await settled(id, 60_000);
    assert.deepEqual([job?.status, job?.paid?.state, job?.paid?.chargedCenticredits], ["failed", "failed", 0]);
    assert.match(job?.error ?? "", /changed after it was priced, so nothing was sent/);
    assert.equal(job?.paid?.referenceChanged, true, "nobody tries it again without another yes");
    assert.equal(heard.submit.has("Too late"), false);
    assert.equal(await submissions(records, "Too late"), 0);
    // A new price is for the copy without sound, and that one goes out.
    const [again] = await settled(await approve(follow("In time", [loud.id])), 60_000);
    const silent = await derived(loud.id);
    assert.equal(again?.paid?.state, "succeeded");
    assert.deepEqual(heard.submit.get("In time"), [silent.data.derived.proxy]);
    await Promise.all(slow.map((one) => settled(one)));
  });
});

it("has three in the works at once and no more, and one take of a shot", async () => {
  assert.deepEqual([...busy], [], "nothing is left over from an earlier test");
  most = 0;
  const same = await newShot();
  await Promise.all([1, 2].map(async (n) => settled(await approve(recipe(`Same shot ${n} [slow]`), same.id))));
  assert.equal(most, 1);
  const shots = await Promise.all([1, 2, 3, 4, 5].map((n) => create("shot", { sceneId, order: `a${n}`, beatIds: [], title: `Shot ${n}`, camera: "", prompt: "", characterIds: [], params: {}, frames: 48 })));
  await Promise.all(shots.map(async ({ id }, n) => settled(await approve(recipe(`Together ${n} [slow]`), id))));
  assert.equal(most, 3);
});

it("won't price a recipe it can't send", async () => {
  await assert.rejects(approve(recipe("Hello", { provider: "nobody" })), /can't send anything to nobody/);
});

it("survives a worker that dies at any moment, and never sends a job twice", async () => {
  const ends: Record<Moment, { state: string; sent: number }> = {
    quoted: { state: "succeeded", sent: 1 },
    asked: { state: "unknown", sent: 0 },
    sent: { state: "unknown", sent: 1 },
    accepted: { state: "succeeded", sent: 1 },
    fetched: { state: "succeeded", sent: 1 },
  };
  const script = fileURLToPath(new URL("./fake-worker.ts", import.meta.url));
  const doomed = at("doomed/records");
  const moments = Object.keys(ends) as Moment[];
  // One worker only quotes and the others only generate, one job at a time each. So a death takes only that job.
  const live = (moment: Moment) => {
    const env = { ...process.env, ALM_SESSION_FILE: sessionFile, ALM_WORK_DIR: at(`work-${moment}`), ALM_FAKE_FOLDER: doomed, ALM_FAKE_SECONDS: "0.2", ALM_CONFIRMED_PROVIDERS: moments.join(",") };
    return spawn(process.execPath, [script], { env: { ...env, ALM_FAKE_NAMES: moments.join(","), ALM_CONCURRENCY: `derive=0,voice=0,render=0,export=0,produce=0,${moment === "quoted" ? "quote=1,generate=0" : "quote=0,generate=1"}` }, stdio: ["ignore", quietly, quietly] });
  };
  await worker.stop();
  const running = new Map(moments.map((moment) => [moment, live(moment)]));
  const died: string[] = [];
  let over = false;
  const watch = (moment: Moment): void => {
    running.get(moment)?.once("exit", (_code, signal) => {
      if (over) return;
      if (signal === "SIGKILL") died.push(moment);
      running.set(moment, live(moment));
      watch(moment);
    });
  };
  moments.forEach(watch);
  try {
    await Promise.all(
      moments.map(async (moment) => {
        // A lease has to run out before anybody may look at the job again. A dead worker holds its provider
        // until then, so each has one of its own.
        const [job] = await settled(await approve(recipe(`A lid [dies ${moment}]`, { provider: moment })), 600_000);
        assert.equal(job?.paid?.state, ends[moment].state, moment);
        assert.equal(await submissions(doomed, `[dies ${moment}]`), ends[moment].sent, moment);
        // These workers were told that the provider's terms are fine.
        const asset = await library.find("asset", String(job.result?.assetId), null);
        assert.equal(asset?.data.rights, job.paid?.state === "succeeded" ? "cleared" : undefined, moment);
      }),
    );
    assert.equal(died.length, moments.length, `died: ${died.join(", ")}`);
  } finally {
    over = true;
    for (const child of running.values()) child.kill("SIGTERM");
  }
});
