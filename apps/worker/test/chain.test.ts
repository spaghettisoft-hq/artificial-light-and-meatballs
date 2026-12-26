// The stills of a set in 3D, from what the page asks for to the pictures the drawer gets: the real API and the real worker,
// with a pretend Codex that writes down what it was shown.
import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { chainIn } from "../../web/src/production/chain.ts";
import { freeDrawings, isOldDrawing, staleStill } from "../../web/src/production/drawing.ts";
import { newId } from "../../web/src/protocol/index.ts";
import { fakeAgents } from "./fake-agents.ts";
import { until } from "./fake-api.ts";
import { kitchen, pretendDrawer, ROOM } from "./set.ts";
import { openStudio } from "./studio.ts";

const studio = await openStudio(undefined, "produce=0,pitch=0,crew=0");
const { at, library, create, patch, http } = studio;
const agents = await fakeAgents(at("agents"));

async function newFilm() {
  const film = newId();
  await create("project", { type: "commercial", title: "Soup", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, film);
  return kitchen(studio, film);
}
const asset = async (id: string | undefined) => (await library.find("asset", id ?? "", null)) ?? assert.fail("The file is gone.");
/** Which assets the drawer was shown, by the small copies that go out. */
async function shownTo(images: readonly string[] | undefined, of: readonly (string | undefined)[]): Promise<(string | undefined)[]> {
  const copies = new Map(await Promise.all(of.map(async (id) => [(await asset(id)).data.derived.proxy, id] as const)));
  return (images ?? []).map((path) => copies.get(/([0-9a-f]{64})/.exec(path)?.[1]));
}

it("draws them one after the other, each from its frame in 3D, the first still, and the one that shows who else is in it", async () => {
  const set = await newFilm();
  const [one, two, three] = [set.first.keyframes[0], ...set.second.keyframes];
  await pretendDrawer(studio, agents, 3);
  const { ended } = await set.draw(set.shots);
  for (const job of await ended()) assert.equal(job.status, "succeeded", job.error);
  const requests = (await agents.requests()).filter(({ prompt }) => prompt.includes("One still frame"));
  assert.equal(requests.length, 3);
  const takes = await set.stills();
  const [first, second, third] = takes.map((take) => take?.data.assetId);
  const all = [one, two, three, set.face, first, second, third];
  // In the order of the set, whoever is quicker, and with exactly these pictures.
  assert.deepEqual(await Promise.all(requests.map(({ images }) => shownTo(images, all))), [[one, set.face], [two, first], [three, first, second]]);
  const [a = "", b = "", c = ""] = requests.map(({ prompt }) => prompt);
  assert.match(a, /Picture 1 that comes with this is this very frame as rough 3D staging\..*\n\nPicture 2 is Karen\./s);
  assert.doesNotMatch(a, /first still of this set|Picture 3/);
  assert.match(b, /Picture 1 [^\n]* rough 3D staging\.[^\n]*\n\nPicture 2 that comes with this is the first still of this set[^\n]*Add no window/);
  assert.doesNotMatch(b, /Picture 3/);
  assert.match(c, /Picture 1 [^\n]* rough 3D staging\.[^\n]*\n\nPicture 2 [^\n]* first still of this set[^\n]*\n\nPicture 3 that comes with this is an earlier still of the same film\. Take from it only Bob: the same face, hair and clothes\./);
  assert.doesNotMatch(c, /Picture 4/);
  // Nobody drew the place empty first, because its walls are in the staging.
  assert.equal((await library.find("set", set.place.id, set.film))?.data.emptyAssetId, undefined);
  // What each was made from stays with it, so the rights of all of that count.
  assert.deepEqual(await Promise.all([first, second, third].map(async (id) => (await asset(id)).data.madeFrom)), [[one], [two, first], [three, first, second]]);
  const now = await set.now();
  assert.deepEqual(takes.map((take) => take && chainIn(take.data.recipe)?.still), [1, 2, 3]);
  for (const [index, shot] of set.shots.entries()) assert.equal(isOldDrawing(now, set.shotNow(now, shot), takes[index]!), false);

  // Another first still leaves the others as they are, and says that they are behind. An approved scene keeps every bit.
  await patch(set.second.scene, { status: "approved" });
  const before = JSON.stringify((await set.stills()).slice(1));
  await pretendDrawer(studio, agents, 1);
  const again = await set.draw([set.shots[0]!]);
  for (const job of await again.ended()) assert.equal(job.status, "succeeded", job.error);
  const after = await set.stills();
  assert.notEqual(after[0]?.id, takes[0]?.id);
  assert.equal(after[0]?.data.number, 2, "It is a new take.");
  assert.equal(JSON.stringify(after.slice(1)), before);
  const later = await set.now();
  assert.deepEqual(set.shots.map((shot, index) => staleStill(later, set.shotNow(later, shot), after[index]!)), [undefined, "master", "master"]);
  assert.deepEqual(set.shots.map((shot, index) => isOldDrawing(later, set.shotNow(later, shot), after[index]!)), [false, true, true]);
  // Each scene can be put right by itself, and follows the new first one.
  await patch((await library.find("scene", set.second.scene.id, set.film))!, { status: "revise" });
  await pretendDrawer(studio, agents, 2);
  for (const job of await (await set.draw(set.shots.slice(1))).ended()) assert.equal(job.status, "succeeded", job.error);
  const fresh = await set.now();
  const last = await set.stills();
  assert.deepEqual(last.map((take) => take?.data.number), [2, 2, 2]);
  assert.equal(chainIn(last[1]!.data.recipe)?.master?.takeId, after[0]?.id);
  assert.deepEqual(set.shots.map((shot, index) => staleStill(fresh, set.shotNow(fresh, shot), last[index]!)), [undefined, undefined, undefined]);
  // Another shot in 3D makes the still of that scene old, and only that one.
  const { previs } = (await library.find("scene", set.first.scene.id, set.film))!.data;
  await patch((await library.find("scene", set.first.scene.id, set.film))!, { previs: { ...previs!, spec: { ...ROOM, shot: { ...ROOM.shot, framing: { size: "CU" } } } } });
  const moved = await set.now();
  assert.deepEqual(set.shots.map((shot, index) => staleStill(moved, set.shotNow(moved, shot), last[index]!)), ["staging", undefined, undefined]);
});

it("draws two of a set one after the other, also when two pages asked at once and neither knew of the other", async () => {
  const set = await newFilm();
  await pretendDrawer(studio, agents, 1);
  for (const job of await (await set.draw(set.shots.slice(0, 1))).ended()) assert.equal(job.status, "succeeded", job.error);
  // Both look at the film before either has asked.
  const reading = await set.now();
  const drawings = set.shots.slice(1).flatMap((shot) => freeDrawings(reading, set.film, [set.shotNow(reading, shot)], [newId()]));
  assert.deepEqual(drawings.map(({ recipe }) => [chainIn(recipe)?.still, chainIn(recipe)?.follows]), [[2, undefined], [3, undefined]]);
  const turn = `turn-${newId()}`;
  await pretendDrawer(studio, agents, 2, turn);
  const jobs = await Promise.all(drawings.map((drawing) => studio.ask("draw", drawing, { project: set.film })));
  await Promise.all(jobs.map((job) => job.started()));
  const sent = async () => (await agents.requests()).filter(({ prompt }) => prompt.includes("One still frame")).length;
  await until(async () => (await sent()) === 1, "the first of the two");
  await sleep(1_500);
  assert.equal(await sent(), 1, "Both have a worker, and only one of them draws.");
  await agents.release(turn);
  for (const job of await Promise.all(jobs.map((one) => one.ended()))) assert.equal(job.status, "succeeded", job.error);
  assert.equal(await sent(), 2);
});

it("never draws one alone when what it follows is blocked, or never came", async () => {
  const set = await newFilm();
  await pretendDrawer(studio, agents, 1);
  const { ended, drawings } = await set.draw(set.shots.slice(0, 1));
  await ended();
  const drawn = async () => (await agents.requests()).filter(({ prompt }) => prompt.includes("One still frame")).length;
  const [still] = await set.stills();
  assert.equal(still?.id, drawings[0]?.takeId);
  // He blocks the first still after the next one was asked for, and before anybody draws it.
  await pretendDrawer(studio, agents, 2);
  const reading = await set.now();
  assert.equal(reading.get("asset", still?.data.assetId)?.data.rights, "unknown", "Nobody has confirmed the terms of the drawer.");
  await patch(await asset(still?.data.assetId), { rights: "blocked" });
  const send = async (recipe: object): Promise<string> => {
    const body = { id: newId(), type: "draw", projectId: set.film, input: { shotId: set.shots[1]!.id, takeId: newId(), recipe } };
    return http.send("/api/jobs", { method: "POST", json: body }).then(() => "", (error: Error) => error.message);
  };
  const [named] = freeDrawings(reading, set.film, [set.shotNow(reading, set.shots[1]!)], [newId()]);
  assert.match(await send(named!.recipe), /is blocked/);
  // Its own frame, too.
  const [own] = set.second.keyframes;
  await patch(await asset(own), { rights: "blocked" });
  assert.deepEqual(freeDrawings(await set.now(), set.film, set.shots.slice(1).map((shot) => set.shotNow(reading, shot)), [newId(), newId()]), [], "The page doesn't even ask, and takes no other still for the first one.");
  const { chain: _, ...params } = named!.recipe.params;
  assert.match(await send({ ...named!.recipe, params: { ...params, chain: { still: 2, keyframe: { frame: 0, mark: "" } } } }), /is blocked/);
  assert.equal(await drawn(), 0, "Nothing went out.");

  // One that fails takes those that wait for it along, and they say why.
  const other = await newFilm();
  await agents.play([{ left: { rateLimits: { primary: { usedPercent: 1 }, secondary: null } }, fail: "Not today." }]);
  const failed = await (await other.draw(other.shots)).ended();
  assert.deepEqual(failed.map(({ status }) => status), ["failed", "failed", "failed"]);
  for (const { error } of failed.slice(1)) assert.match(error ?? "", /^The first still of this set isn't there/);
  assert((await agents.requests()).every(({ prompt }) => !prompt.includes("Picture 2 that comes with this is the first still")));
});
