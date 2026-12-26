// What a still of a set follows, and when it is behind. How the worker draws them is in `apps/worker/test/chain.test.ts`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type DataOf, type EditableKind, newId, previsMark, type PrevisSpec } from "../protocol";
import type { Store } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { chainIn, chainOf, staleStill, stillOf } from "./chain";
import { type Drawing, drawnFrom, freeDrawings, isOldDrawing, nextToDraw, whyHeld } from "./drawing";
import { drawStills, rechain } from "./rechain";
import { sceneMark } from "./scene-mark";
import { drawingsFor } from "./stills";

const SPEC: PrevisSpec = { version: 1, shot: { width: 1280, height: 720, fps: 24, frames: 96, framing: { size: "WS" } }, assets: [] };
let store: Store;
let studio: FakeStudio;

const file = (more: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({ sha256: newId(), name: "a", mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });
async function add<K extends EditableKind>(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await vi.waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
async function change(id: string, patch: object): Promise<void> {
  const { seq } = studio;
  await studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: 99, patch: { ...patch } }] });
  await vi.waitFor(() => expect(store.replica.serverCopy(id)?.rev).toBe(studio.entities.get(id)?.rev));
  expect(studio.seq).toBeGreaterThan(seq);
}
const shot = (id: string) => store.get("shot", id) ?? expect.fail("The shot is gone.");
const previs = (keyframeAssetIds: string[], spec = SPEC): DataOf<"scene">["previs"] => ({ mode: "keyframe", spec, assetId: "clip", keyframeAssetIds, keyframeFrames: keyframeAssetIds.map((_, index) => index * 48), mark: previsMark(spec) });

beforeEach(async () => {
  const beat = (id: string, speaker: string) => ({ id, speaker, line: "Well.", advance: { type: "frames" as const, frames: 48 } });
  const film = await openFilm([
    { id: "breakfast", title: "Breakfast", action: "Karen cooks.", setId: "kitchen", previs: previs(["k1"]), beats: [beat("b1", "Karen")] },
    { id: "lunch", title: "Lunch", action: "Bob eats.", setId: "kitchen", previs: previs(["k2", "k3"]), beats: [beat("b2", "Bob"), beat("b3", "Bob")] },
    { id: "porch", title: "The porch", action: "Karen and Dave wait.", beats: [beat("b4", "Karen"), beat("b5", "Dave")] },
  ]);
  ({ store, studio } = film);
  await add("set", "kitchen", { name: "The kitchen", category: "location", description: "Green walls", notes: "", referenceAssetIds: [] });
  for (const id of ["k1", "k2", "k3"]) await add("asset", id, file({ origin: "render" }), null);
  await add("asset", "clip", file({ origin: "render", media: "video", mime: "video/mp4", frames: 96, fps: 24 }), null);
  for (const [id, sceneId, beatId, order] of [["s1", "breakfast", "b1", "a0"], ["s2", "lunch", "b2", "a0"], ["s3", "lunch", "b3", "a1"], ["s4", "porch", "b4", "a0"], ["s5", "porch", "b5", "a1"]] as const) {
    await add("shot", id, { sceneId, order, beatIds: [beatId], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
  }
});
afterEach(async () => {
  await settled(store);
  store.close();
  localStorage.clear();
});

const plan = (...ids: string[]): Drawing[] => drawingsFor(store, PROJECT, ids.map(shot), ids.map((id) => `new-${id}`));
const chainOfPlan = ({ recipe }: Drawing) => chainIn(recipe);
/** The studio draws them, each as it was asked for. */
async function drawn(drawings: readonly Drawing[], number = 1): Promise<void> {
  for (const { shotId, takeId, recipe } of drawings) {
    await add("asset", `${takeId}-${number}-file`, file(), null);
    await add("take", `${takeId}-${number}`, { shotId, number, assetId: `${takeId}-${number}-file`, recipe, status: "ready" });
  }
}
/** All three of the kitchen, with their real names. */
async function drawKitchen(): Promise<void> {
  for (const id of ["s1", "s2", "s3"]) await drawn(plan(id).map((one) => ({ ...one, takeId: `t-${id}` })));
}
const stale = (id: string) => {
  const take = stillOf(store, shot(id)) ?? expect.fail("It has no still.");
  expect(isOldDrawing(store, shot(id), take)).toBe(staleStill(store, shot(id), take) !== undefined);
  return staleStill(store, shot(id), take);
};

it("goes through a place in the order of the film, whatever scene a shot is in, and leaves other places alone", () => {
  expect(chainOf(store, shot("s3")).map(({ id }) => id)).toEqual(["s1", "s2", "s3"]);
  expect(chainOf(store, shot("s4")).map(({ id }) => id)).toEqual(["s4", "s5"]);
  const [one, two, three] = plan("s1", "s2", "s3");
  expect([one, two, three].map((each) => each && chainOfPlan(each))).toEqual([
    { still: 1, keyframe: { frame: 0, mark: previsMark(SPEC) } },
    { still: 2, keyframe: { frame: 0, mark: previsMark(SPEC) }, master: { takeId: "new-s1", shows: [] } },
    // Nobody has a picture of Bob, so he comes from the still that he is in. Without that one it would still wait for it.
    { still: 3, keyframe: { frame: 48, mark: previsMark(SPEC) }, master: { takeId: "new-s1", shows: [] }, hero: { takeId: "new-s2", shows: ["Bob"] }, follows: ["new-s2"] },
  ]);
  // Its frame in 3D is the first of its pictures, and says so nowhere among the names.
  expect([one, two, three].map((each) => each?.recipe.referenceAssetIds)).toEqual([["k1"], ["k2"], ["k3"]]);
  expect(three?.recipe.params).toMatchObject({ roles: { k3: "image_references" }, setId: "kitchen" });
  for (const each of [one, two, three]) expect([each?.recipe.params.after, each?.recipe.params.empty, each?.recipe.params.pictures]).toEqual([undefined, undefined, undefined]);
  // A further still is of its own lines.
  expect(three?.recipe.prompt).toContain("In the picture: Bob.");
});

it("draws a scene without 3D as it always did, and lets its further shots follow the first", () => {
  const [first, second] = plan("s4", "s5");
  expect(first && chainOfPlan(first)).toBeUndefined();
  expect(second && chainOfPlan(second)).toEqual({ still: 2, master: { takeId: "new-s4", shows: ["Dave"] } });
  expect(second?.recipe.referenceAssetIds).toEqual([]);
});

it("draws nothing in 3D without a cleared frame, and says what to do about it", async () => {
  await change("k2", { rights: "unknown" });
  expect(plan("s2")).toEqual([]);
  expect(whyHeld(store, shot("s2"))).toBe("The frame in 3D of Still 2 has a picture in it that isn’t cleared, so nothing is drawn from it. Clear that picture, or take it out of the shot, and film it again.");
  await change("k2", { rights: "cleared" });
  await change("lunch", { previs: { ...previs(["k2"]) } });
  expect(plan("s1", "s2", "s3").map(({ shotId }) => shotId)).toEqual(["s1", "s2"]);
  expect(whyHeld(store, shot("s3"))).toBe("Still 3 has no frame in 3D to be drawn from. Film its scene in 3D again first.");
  // Without the first one of them nobody follows the second, however good its own frame is.
  await change("k1", { rights: "unknown" });
  expect(plan("s1", "s2", "s3")).toEqual([]);
});

it("never makes another still the first one of a set, when that is missing or blocked", async () => {
  await drawKitchen();
  await change("t-s1-1-file", { rights: "blocked" });
  expect(plan("s3"), "The second one is there, and is no master.").toEqual([]);
  expect(whyHeld(store, shot("s3"))).toBe("Still 3 is drawn after Still 1 of “Breakfast”, which is blocked. Draw that one first.");
  expect(plan("s1", "s3").map((one) => chainOfPlan(one)?.master?.takeId)).toEqual([undefined, "new-s1"]);
  // Asked for the third one, he gets a first one that may go along as well.
  expect(rechain(store, ["s3"])).toBe(true);
  await vi.waitFor(() => expect(asked()).toHaveLength(2));
  expect(asked().map(({ shotId }) => shotId)).toEqual(["s1", "s3"]);
  expect(chainOfPlan(asked()[1]!)?.master?.takeId).toBe(asked()[0]?.takeId);
});

it("asks for no first still where he has said no, or put a picture of his own, and says so", async () => {
  await change("breakfast", { status: "approved" });
  expect(rechain(store, ["s2"])).toBe(false);
  expect(store.notice?.text).toBe("Still 2 is drawn after Still 1 of “Breakfast”, which isn’t there. Its scene is approved, so set that to Revise and draw it first.");
  await change("breakfast", { status: "open" });
  await add("asset", "mine", file({ origin: "upload" }), null);
  await change("b1", { frameAssetId: "mine" });
  expect(drawStills(store, store.get("scene", "lunch")!)).toBe(false);
  expect(store.notice?.text).toBe("Still 2 is drawn after Still 1 of “Breakfast”, which isn’t there. Draw that one first.");
  await settled(store);
  expect(asked()).toEqual([]);
  // A run passes them over, and goes on with a scene that has nothing to wait for.
  expect(nextToDraw(store, PROJECT, "run")?.id).toBe("s4");
  expect(rechain(store, ["s1", "s2"])).toBe(true);
  await vi.waitFor(() => expect(asked().map(({ shotId }) => shotId)).toEqual(["s1", "s2"]));
});

it("draws a still that is behind from what it follows now, and never from the old one", async () => {
  await drawKitchen();
  const from = () => drawnFrom(store, shot("s2"), stillOf(store, shot("s2"))!, "Closer", plan("s2")[0]!).recipe.params;
  expect(from().from).toEqual({ takeId: "t-s2-1", change: "Closer" });
  await drawn(plan("s1").map((one) => ({ ...one, takeId: "t-s1" })), 2);
  // The old picture has the old room in it.
  expect([from().from, from().over, chainIn({ params: from() })?.master?.takeId]).toEqual([undefined, "t-s2-1", "t-s1-2"]);
});

it("marks a scene by everything that its stills are drawn from and checked by", async () => {
  await drawKitchen();
  await add("character", "bob", { name: "Bob", description: "Forty", notes: [], wardrobe: "A gray suit", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
  const mark = () => sceneMark(store, store.get("scene", "lunch")!);
  const seen = new Set([mark()]);
  const changes: [id: string, patch: object][] = [
    ["lunch", { action: "Bob eats soup." }], ["s2", { camera: "Low angle" }], ["s2", { prompt: "Bob looks up." }], ["s2", { characterIds: ["bob"] }], ["b2", { action: "He nods." }],
    ["bob", { wardrobe: "A red sweater" }], ["bob", { description: "Fifty" }], ["kitchen", { description: "Blue walls" }], [PROJECT, { look: "Everything is felt." }],
    ["lunch", { previs: { ...previs(["k2", "k3"]), diagnostics: [{ kind: "outOfFrame", from: 0, to: 4, what: "Bob out of frame", fix: "Pick a wider size." }] } }],
    ["k3", { rights: "unknown" }], ["t-s2-1-file", { rights: "temp" }],
  ];
  for (const [id, patch] of changes) {
    const before = seen.size;
    await change(id, patch);
    expect(seen.add(mark()).size, `${id} ${JSON.stringify(patch)}`).toBe(before + 1);
  }
  // Another scene is none of its business.
  await change("porch", { action: "Nobody waits." });
  expect(seen.has(mark())).toBe(true);
});

it("says which stills are behind once something they follow changes, and touches none of them", async () => {
  await drawKitchen();
  expect(["s1", "s2", "s3"].map(stale)).toEqual([undefined, undefined, undefined]);
  const before = JSON.stringify(["t-s2-1", "t-s3-1"].map((id) => store.get("take", id)));
  const marks = () => ["breakfast", "lunch"].map((id) => sceneMark(store, store.get("scene", id)!));
  const [breakfast, lunch] = marks();
  await drawn(plan("s1").map((one) => ({ ...one, takeId: "t-s1" })), 2);
  expect(["s1", "s2", "s3"].map(stale)).toEqual([undefined, "master", "master"]);
  expect(marks().map((mark, index) => mark === [breakfast, lunch][index])).toEqual([false, false]);
  expect(JSON.stringify(["t-s2-1", "t-s3-1"].map((id) => store.get("take", id)))).toBe(before);
  // Back to the first one, and they go together again.
  await change("s1", { pickedTakeId: "t-s1-1" });
  expect(["s1", "s2", "s3"].map(stale)).toEqual([undefined, undefined, undefined]);
  // Bob looks different in another still of the second one.
  await drawn(plan("s2").map((one) => ({ ...one, takeId: "t-s2" })), 2);
  expect(stale("s3")).toBe("hero");
  // Another shot in 3D counts before it is filmed.
  const spec: PrevisSpec = { ...SPEC, shot: { ...SPEC.shot, framing: { size: "CU" } } };
  await change("lunch", { previs: { ...previs(["k2", "k3"]), spec } });
  expect(["s1", "s2", "s3"].map(stale)).toEqual([undefined, "staging", "staging"]);
});

it("never follows one that follows it", async () => {
  await drawKitchen();
  // Bob comes into the first scene only now, and the later still already has him. The first one doesn't go by it, or each
  // would make the other old for ever.
  await change("breakfast", { action: "Karen and Bob cook." });
  const [first] = plan("s1");
  expect(first && chainOfPlan(first)).toEqual({ still: 1, keyframe: { frame: 0, mark: previsMark(SPEC) } });
  await drawn([{ ...first!, takeId: "t-s1" }], 2);
  expect(["s1", "s2"].map(stale)).toEqual([undefined, "master"]);
});

function asked(): Drawing[] {
  return [...studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === "draw" ? [one.data.input as unknown as Drawing] : []));
}

it("draws the first still along with one that has none to follow, and only what isn’t on its way", async () => {
  expect(rechain(store, ["s3"])).toBe(true);
  await vi.waitFor(() => expect(asked()).toHaveLength(2));
  expect(asked().map(({ shotId }) => shotId)).toEqual(["s1", "s3"]);
  expect(chainOfPlan(asked()[1]!)?.master?.takeId).toBe(asked()[0]?.takeId);
  expect(rechain(store, ["s3"])).toBe(false);
  // The one in between follows the same first still, which is still on its way.
  expect(drawStills(store, store.get("scene", "lunch")!)).toBe(true);
  await vi.waitFor(() => expect(asked()).toHaveLength(3));
  expect(asked()[2]?.shotId).toBe("s2");
  // It waits for the later one too, because that was asked for before, and two of a set are never drawn at once.
  expect(chainOfPlan(asked()[2]!)).toMatchObject({ still: 2, master: { takeId: asked()[0]?.takeId }, follows: [asked()[1]?.takeId] });
});

it("asks for nothing in an approved scene", async () => {
  await drawKitchen();
  await change("lunch", { status: "approved" });
  const before = JSON.stringify([...studio.entities.values()]);
  expect(rechain(store, ["s2", "s3"])).toBe(false);
  expect(drawStills(store, store.get("scene", "lunch")!)).toBe(false);
  expect(store.notice?.text).toBe("This scene is approved. Set it to Revise to draw its stills again.");
  await settled(store);
  expect(JSON.stringify([...studio.entities.values()])).toBe(before);
});

it("changes sceneMark when a waiting drawing fails, and scopes a note only to the requested shot", async () => {
  // Waiting -> failed must change the scene mark so QA doesn't stay falsely clean.
  const waiting = "t-wait";
  await add("take", waiting, { shotId: "s2", number: 1, status: "waiting", recipe: { provider: "codex", model: "m", prompt: "", params: {}, referenceAssetIds: [] } });
  const whileWaiting = sceneMark(store, store.get("scene", "lunch")!);
  await change(waiting, { status: "failed", reason: "Stopped." });
  expect(sceneMark(store, store.get("scene", "lunch")!)).not.toBe(whileWaiting);

  // Scoping a note with pasted pictures ensures an automatically prepended Still 1 never receives it.
  const s1 = store.get("shot", "s1")!;
  const s2 = store.get("shot", "s2")!;
  const wish = { sentences: [{ text: "Make it warmer.", marks: [], isHeard: false }], marks: [], pictures: [{ assetId: "pasted-1" }] };
  const scoped = freeDrawings(store, PROJECT, [s1, s2], ["t1", "t2"], () => undefined, (shot) => (shot.id === "s2" ? wish : undefined));
  expect(scoped.map(({ shotId }) => shotId)).toEqual(["s1", "s2"]);
  expect(scoped[0]?.recipe.params.note).toBeUndefined();
  expect(scoped[1]?.recipe.params.note).toEqual(wish);
});
