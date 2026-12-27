// How a character is made whole, without anybody drawing.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ffmpeg } from "../../../engines/tool.ts";
import type { DataOf, EntityOf } from "../../web/src/protocol/index.ts";
import { inSquares, withPicture } from "../src/jobs/develop.ts";
import { oneView } from "../src/people/views.ts";
import { frontOf, lookPatch, type Person, styleOf } from "../src/people/person.ts";
import { FIRST, forAScene, inSpareTime, inTurn, LATER, PLACE, sketchRank, STORYBOARD } from "../src/people/turns.ts";
import { type Along, drawOnly, NotWanted } from "../src/people/draw-person.ts";
import { newFacts, readColors, type Words } from "../src/people/words.ts";
import { Refused } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-people-"));
after(() => rm(folder, { recursive: true, force: true }));
const { signal } = new AbortController();

type Character = DataOf<"character">;
const someone = (extra: Partial<Character> = {}): Character => ({ name: "Gil", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...extra });
const entity = (kind: string, id: string, data: object, projectId: string | null = null) => ({ id, kind, projectId, rev: 1, deleted: false, data }) as unknown as EntityOf<"character">;

it("draws no more at once than he set, and what he waits for comes first", async () => {
  const order: string[] = [];
  let now = 0;
  let most = 0;
  const draw = (name: string, rank: number) =>
    inTurn({ signal }, { rank, most: 2 }, async () => {
      order.push(name);
      most = Math.max(most, (now += 1));
      await sleep(20);
      now -= 1;
    });
  await Promise.all([draw("a view", LATER), draw("another view", LATER), draw("a third view", LATER), draw("a scene", STORYBOARD), draw("his version", FIRST)]);
  assert.equal(most, 2);
  assert.deepEqual(order, ["a view", "another view", "his version", "a scene", "a third view"]);
});

it("stops what nobody waits for when a scene comes, and begins it again once no scene is made any more", async () => {
  const order: string[] = [];
  const started = new Map<string, () => void>();
  const bothStarted = Promise.all(["the back", "the hands"].map((name) => new Promise<void>((resolve) => started.set(name, resolve))));
  const scene1Done = Promise.withResolvers<void>();
  const scenesDone = Promise.withResolvers<void>();
  const waitUntilDone = (until: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (until.aborted) return reject(until.reason);
      const onAbort = () => reject(until.reason);
      until.addEventListener("abort", onAbort, { once: true });
      void scenesDone.promise.then(() => {
        until.removeEventListener("abort", onAbort);
        resolve();
      });
    });
  const sheet = (name: string) => inSpareTime({ signal }, 2, async (until) => {
    order.push(name);
    started.get(name)?.();
    await waitUntilDone(until);
    order.push(`${name} is there`);
    return name;
  });
  const scene = (name: string, waitFor?: Promise<void>, onDone?: () => void) => forAScene(async () => {
    // It is on its way, and what it needs isn't there yet.
    if (waitFor) await waitFor;
    await inTurn({ signal }, { rank: STORYBOARD, most: 2 }, async () => {
      order.push(name);
      await sleep(10);
    });
    onDone?.();
  });
  const sheets = [sheet("the back"), sheet("the hands")];
  await bothStarted;
  await Promise.all([scene("scene 1", undefined, () => scene1Done.resolve()), scene("scene 2", scene1Done.promise)]);
  scenesDone.resolve();
  assert.deepEqual(await Promise.all(sheets), ["the back", "the hands"]);
  // The one that began last made room at once. The other one was left alone, because one place was enough.
  assert.deepEqual(order.slice(0, 3), ["the back", "the hands", "scene 1"]);
  assert.equal(order.filter((one) => one === "the back").length, 1);
  assert.deepEqual(order.filter((one) => one.startsWith("the hands")), ["the hands", "the hands", "the hands is there"]);
  assert(order.lastIndexOf("the hands") > order.indexOf("scene 2"), "Not between two scenes.");
});

it("asks what may go out when its turn has come, each time, and not when it was asked for", async () => {
  let asked = 0;
  let isBlocked = false;
  const http = { json: async () => {
    asked += 1;
    if (isBlocked) throw new Refused(422, "blocked", "Gil is blocked, so nobody draws him.", {});
    return { assetIds: ["front"] };
  } };
  const said: string[] = [];
  const ctx = { http, signal, jobId: "j", lease: "l", folder } as unknown as JobContext;
  const sheet = (along: Along[]) => drawOnly(ctx, { prompt: "The back.", along, aspect: "1:1", by: "codex", rank: LATER, most: 1, onStart: () => said.push("on"), onStop: () => said.push("off") });
  await forAScene(async () => {
    const drawn = [sheet([{ assetId: "front", isNeeded: true, words: () => "" }]), sheet([])].map((one) => assert.rejects(one, /Gil is blocked/));
    await sleep(20);
    assert.deepEqual([asked, said], [0, []]);
    isBlocked = true;
    void Promise.all(drawn).then(() => said.push("over"));
  });
  for (let tries = 0; !said.includes("over") && tries < 1_000; tries++) await sleep(5);
  assert.deepEqual([asked, said], [2, ["on", "off", "on", "off", "over"]]);
});

it("begins no sheet in the moment between two scenes, and draws no version of somebody he has decided on", async () => {
  const order: string[] = [];
  const scene = (name: string) => forAScene(() => inTurn({ signal }, { rank: STORYBOARD, most: 1 }, async () => void order.push(name)));
  const sheet = scene("scene 1").then(() => inSpareTime({ signal }, 1, async () => void order.push("the back")));
  await sleep(100);
  // Its job was only picked up now.
  await scene("scene 2");
  await sheet;
  assert.deepEqual(order, ["scene 1", "scene 2", "the back"]);

  const http = { json: () => assert.fail("Nothing goes out.") };
  const ctx = { http, signal } as unknown as JobContext;
  await assert.rejects(drawOnly(ctx, { prompt: "Version 2.", along: [], aspect: "1:1", by: "codex", rank: sketchRank(1, 0), most: 1, isWanted: async () => false }), NotWanted);
});

it("stops a sheet for good when its job is stopped, and says what went wrong with one", async () => {
  const stop = new AbortController();
  const stopped = inSpareTime({ signal: stop.signal }, 1, (until) => sleep(1_000, "never", { signal: until }));
  await sleep(5);
  stop.abort(new Error("The director stopped it"));
  await assert.rejects(stopped, /The director stopped it/);
  await assert.rejects(inSpareTime({ signal }, 1, () => Promise.reject(new Error("No picture"))), /No picture/);
  assert.equal(await inTurn({ signal }, { rank: STORYBOARD, most: 1 }, async () => "drawn"), "drawn");
});

it("draws everybody's first sketch before the places, and then the others, with the star first each time", async () => {
  const order: string[] = [];
  const draw = (name: string, rank: number) => inTurn({ signal }, { rank, most: 1 }, async () => void order.push(name));
  const busy = inTurn({ signal }, { rank: FIRST, most: 1 }, () => sleep(10));
  await Promise.all([busy, draw("a scene", STORYBOARD), draw("Fern 2", sketchRank(1, 1)), draw("Fern 1", sketchRank(0, 1)), draw("the porch", PLACE), draw("Grandma 3", sketchRank(2, 0)), draw("Grandma 2", sketchRank(1, 0)), draw("Grandma 1", sketchRank(0, 0)), draw("one he asked for", FIRST)]);
  assert.deepEqual(order, ["one he asked for", "Grandma 1", "Fern 1", "the porch", "Grandma 2", "Fern 2", "Grandma 3", "a scene"]);
});

it("gives its place up when its job is stopped, and the rest go on", async () => {
  const stop = new AbortController();
  const first = inTurn({ signal }, { rank: LATER, most: 1 }, () => sleep(30));
  const stopped = inTurn({ signal: stop.signal }, { rank: LATER, most: 1 }, async () => assert.fail("It was stopped."));
  const last = inTurn({ signal }, { rank: LATER, most: 1 }, async () => "drawn");
  stop.abort(new Error("The director stopped it"));
  await assert.rejects(stopped, /The director stopped it/);
  assert.equal((await Promise.all([first, last]))[1], "drawn");
});

it("cuts a page of faces into its six squares", async () => {
  const page = join(folder, "page.png");
  const colors = ["red", "lime", "blue", "yellow", "white", "black"];
  const boxes = colors.map((color, index) => `drawbox=x=${(index % 3) * 200}:y=${Math.floor(index / 3) * 200}:w=200:h=200:c=${color}:t=fill`).join(",");
  await ffmpeg(["-f", "lavfi", "-i", "color=gray:s=600x400", "-vf", `format=rgb24,${boxes}`, "-frames:v", "1", page]);
  const squares = await inSquares(page, { folder, signal });
  const seen = await Promise.all(squares.map(async (path) => (await ffmpeg(["-i", path, "-vf", "scale=1:1:flags=area,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"])).toString("hex")));
  // Nothing of a neighbor is in any of them, or its color would be mixed.
  assert.deepEqual(seen, ["ff0000", "00ff00", "0000ff", "ffff00", "ffffff", "000000"]);
});

it("reads a color where the picture has it, also when the spot is a little off", async () => {
  const path = join(folder, "coat.png");
  await ffmpeg(["-f", "lavfi", "-i", "color=0xdddddd:s=400x600", "-vf", "format=rgb24,drawbox=x=100:y=200:w=200:h=200:c=0xc05522:t=fill", "-frames:v", "1", path]);
  const spots = [{ name: "Coat", hex: "#b85020", x: 0.22, y: 0.5 }, { name: "", hex: "#ffffff", x: 0.5, y: 0.5 }, { name: "Nonsense", hex: "orange", x: 0.5, y: 0.5 }];
  const [coat, ...none] = await readColors(path, spots, signal);
  assert.equal(coat?.name, "Coat");
  assert.match(coat?.hex ?? "", /^#c[01]5[45]2[123]$/);
  assert.deepEqual(none, []);
});

it("fills in only what is empty, so his own words stay", () => {
  const words: Words = { backstory: "From a harbor town.", wants: "Quiet.", mood: "Dry.", relations: "", speechStyle: "Short.", catchphrases: ["Don’t touch that.", "Don’t touch that. "], neverSays: ["Sorry"], mannerisms: "Stands wide.", heightCm: 171.6, outfit: { name: "", words: "" }, colors: [], voice: "bm_lewis", exactly: "" };
  const facts = newFacts(someone({ wants: "One ship to need him.", catchphrases: ["She’s fine."], mannerisms: " " }), words);
  assert.deepEqual(facts, { backstory: "From a harbor town.", mood: "Dry.", speechStyle: "Short.", neverSays: ["Sorry"], mannerisms: "Stands wide.", heightCm: 172, voice: { engine: "scratch", voiceId: "bm_lewis", speed: 1 } });
});

it("puts a new picture in its place to look at, and never in place of the one he approved", () => {
  const front = { id: "f", place: "front" as const, assetId: "a", candidateIds: ["b"] };
  assert.deepEqual(withPicture([front], { place: "side" }, "s", undefined, "new"), [front, { id: "new", place: "side", candidateIds: ["s"] }]);
  assert.deepEqual(withPicture([front], { place: "front" }, "c", { id: "f" }, "new"), [{ ...front, candidateIds: ["c", "b"] }]);
  assert.deepEqual(withPicture([front], { place: "front" }, "b", { id: "f" }, "new"), [front], "The same one twice is one.");
  // The side in a bathrobe is not the side in what they usually wear.
  const robe = { id: "r", place: "side" as const, outfitId: "robe", candidateIds: ["in-a-robe"] };
  const look = { outfits: [{ id: "robe", name: "Robe", words: "" }] };
  assert.deepEqual(withPicture([robe], { place: "side" }, "s", undefined, "new", look), [robe, { id: "new", place: "side", candidateIds: ["s"] }]);
  const happy = withPicture([], { place: "face", feeling: "happy" }, "h", undefined, "1");
  assert.equal(withPicture(happy, { place: "face", feeling: "sad" }, "s", undefined, "2").length, 2);
});

it("changes one look and leaves the others and the person alone", () => {
  const looks = [{ id: "clay", name: "Clay", sheet: [] }, { id: "ink", name: "Ink", sheet: [] }];
  assert.deepEqual(lookPatch(someone({ looks }), "ink", { colors: [{ name: "Skin", hex: "#fff" }] }), { looks: [looks[0], { ...looks[1], colors: [{ name: "Skin", hex: "#fff" }] }] });
  assert.deepEqual(lookPatch(someone({ looks }), undefined, { colors: [] }), { colors: [] });
});

it("takes the look from the kit's own pictures, or else from somebody of the cast or the workspace's films, invented people first", async () => {
  const picture = (id: string, more = {}) => entity("asset", id, { media: "image", rights: "cleared", origin: "generated", ...more });
  const front = (assetId: string) => ({ sheet: [{ id: "f", place: "front" as const, assetId, candidateIds: [] }] });
  const studio = (kit: object) => [
    entity("brand", "kit", { name: "Whistle-Stop", version: 1, look: "Felt.", endCards: [], ...kit }), ...["film", "other"].map((id) => entity("project", id, { brandId: "kit" })), entity("project", "alone", { look: "Clay." }),
    picture("close"), picture("photo", { photoOfPerson: true }), picture("gail-front"), picture("his-front"), picture("still", { origin: "import" }),
    entity("character", "gail", someone(front("gail-front"))), entity("character", "him", someone({ ...front("his-front"), likeness: "consented" })), entity("character", "ann", someone({ referenceAssetIds: ["photo", "still"] })),
  ];
  // He plays in this film, and Ann in another one of the workspace.
  const plays: Record<string, string> = { film: "him", other: "ann", alone: "nobody" };
  const style = async (kit: object, film: string | null = "film", workspaceId?: string, personId = "new") => {
    const library = { studio: async () => studio(kit), project: async (id: string) => [...studio(kit), entity("beat", `beat-${id}`, { characterId: plays[id] }, id)] };
    const { assetIds, isPerson } = await styleOf({ library, projectId: film, signal } as unknown as JobContext, workspaceId, personId);
    return [assetIds, isPerson];
  };
  assert.deepEqual(await style({ lookAssetIds: ["photo", "close"], castIds: ["gail"] }), [["close"], false]);
  assert.deepEqual(await style({ castIds: ["him", "gail"] }), [["gail-front"], true]);
  // Nobody learns from their own picture, and somebody of the cast without one doesn't stand in the way.
  assert.deepEqual(await style({ castIds: ["gail"] }, "film", undefined, "gail"), [["still"], true]);
  assert.deepEqual(await style({}), [["still"], true]);
  assert.deepEqual(await style({}, null, "kit"), [["still"], true]);
  // A film of no workspace learns from nobody else's people.
  assert.deepEqual(await style({}, "alone"), [[], false]);
  assert.deepEqual(await style({}, null), [[], false]);
});

it("draws the front again as a front, and another outfit in its own clothes", () => {
  assert.deepEqual(oneView({ place: "front" }, "Slouches.").places, [{ place: "front" }]);
  assert.match(oneView({ place: "side" }, "", "A red robe.").prompt, /wears this instead: A red robe\.$/);
});

it("knows the front of the usual outfit from another one's", () => {
  const outfits = [{ id: "robe", name: "Robe", words: "" }];
  const sheet: Person["data"]["sheet"] = [{ id: "1", place: "front", outfitId: "robe", assetId: "in-a-robe", candidateIds: [] }, { id: "2", place: "front", assetId: "usual", candidateIds: [] }];
  assert.equal(frontOf(someone({ outfits, sheet })), "usual");
  assert.equal(frontOf(someone({ sheet: [{ id: "3", place: "front", candidateIds: ["not yet"] }] })), undefined);
});
