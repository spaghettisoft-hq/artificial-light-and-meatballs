// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { spendingLine } from "../production/spending";
import type { DataOf, Kind, Recipe } from "../protocol";
import type { Store } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { needsOf } from "./needs";

let open: { store: Store; studio: FakeStudio } | undefined;
afterEach(() => open?.store.close());

async function film(project: Partial<DataOf<"project">> = {}) {
  open = await openFilm([{ id: "kitchen", beats: [{ id: "b1", line: "Is that my pot?" }] }, { id: "porch" }], project);
  return open.store;
}

async function add<K extends Kind>(kind: K, id: string, data: DataOf<K>): Promise<void> {
  await open?.studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId: PROJECT, data }] });
  await vi.waitFor(() => expect(open?.store.get(kind, id)).toBeTruthy());
}

const recipe: Recipe = { provider: "higgsfield", model: "x", prompt: "", params: {}, referenceAssetIds: [] };
const shot: DataOf<"shot"> = { sceneId: "kitchen", order: "a0", beatIds: ["b1"], title: "The lid", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 };
const approval = (more: Partial<DataOf<"approval">>): DataOf<"approval"> => ({
  provider: "higgsfield", shotIds: ["shot"], capCenticredits: 4000, basis: "", status: "requested", expiresAt: "2099-01-01T00:00:00Z",
  reservedCenticredits: 0, spentCenticredits: 0, reason: "", ...more,
});
const paidJob = (more: Partial<NonNullable<DataOf<"job">["paid"]>>, input = {}): DataOf<"job"> => ({
  type: "generate", input: { shotId: "shot", ...input }, status: "failed", attempt: 1, error: "Lost",
  paid: { provider: "higgsfield", model: "x", quoteCenticredits: 600, reservedCenticredits: 600, state: "unknown", ...more },
});
const cut = (number: number, status: "ready" | "approved"): DataOf<"cut"> => ({
  name: `Cut ${number}`, number, status, sections: [], basis: {}, format: { width: 1920, height: 1080, fps: 24 },
  mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 },
});
const note = (state: "done" | "draft", source: "owner" | "panel"): DataOf<"note"> => ({ body: "Hold it", state, source, target: { sceneId: "porch" }, ...(state === "done" && { reply: "Held for 12 frames" }) });

it("puts money first, and opens each thing at its own spot", async () => {
  const store = await film();
  await add("shot", "shot", shot);
  await add("note", "n1", note("done", "owner"));
  await add("take", "t1", { shotId: "shot", number: 1, recipe, status: "ready" });
  await add("take", "t2", { shotId: "shot", number: 2, recipe, status: "ready" });
  await add("cut", "c1", cut(1, "ready"));
  await add("job", "lost", paidJob({}));
  await add("job", "over", paidJob({ state: "succeeded", stoppedProvider: true }));
  await add("approval", "ask", approval({}));
  expect(needsOf(store).map(({ text, href }) => [text, href])).toEqual([
    ["Let Higgsfield go on, or not", "/queue"],
    ["Approve 40 credits", "/p/p1/produce?shot=shot&open=request-ask"],
    ["Settle an unclear charge", "/p/p1/produce?shot=shot"],
    ["Watch Cut 1", "/p/p1/edit?cut=c1&view=review&f=0"],
    ["Choose from 2 takes", "/p/p1/produce?scene=kitchen&shot=shot"],
    ["Look at 1 finished note", "/p/p1/edit?note=n1&view=review"],
  ]);
});

it("says each kind of thing once for a film, however many there are", async () => {
  const store = await film();
  await add("shot", "shot", shot);
  for (const id of ["l1", "l2", "l3"]) await add("job", id, paidJob({}));
  for (const id of ["f1", "f2"]) await add("note", id, note("draft", "panel"));
  const needs = needsOf(store);
  expect(needs.map(({ text }) => text)).toEqual(["Settle 3 unclear charges", "Answer 2 findings"]);
  expect(needs[0]?.about).toBe("The Window · 18 credits held");
});

it("leads to where a run stopped: Script while nothing is written, and Rough Cut once a drawing is missing", async () => {
  const store = await film();
  const run = (type: string, input: Record<string, unknown>): DataOf<"job"> => ({ type, input: { run: "run-1", ...input }, status: "failed", error: `The ${type} stopped.`, attempt: 1 });
  await add("job", "j1", run("write", { from: "drafts" }));
  store.change("Empty it", (tx) => { for (const scene of store.list("scene", PROJECT)) tx.delete(scene.id); });
  expect(needsOf(store).map(({ text, href }) => [text, href])).toEqual([["The write stopped.", "/p/p1/script"]]);
  store.undo();
  await add("shot", "shot", shot);
  await add("job", "j2", run("draw", { shotId: "shot" }));
  expect(needsOf(store).map(({ text, href }) => [text, href])).toEqual([["Look at 1 scene without a drawing", "/p/p1/rough-cut"]]);
});

it("finds the shot behind a voice whose charge is unclear", async () => {
  const store = await film();
  await add("shot", "shot", shot);
  await add("job", "voice", paidJob({}, { shotId: undefined, beatId: "b1" }));
  expect(needsOf(store)[0]?.href).toBe("/p/p1/produce?shot=shot");
});

it("asks only about the newest cut, and is quiet when nothing waits or the film is put away", async () => {
  const store = await film();
  expect(needsOf(store)).toEqual([]);
  await add("cut", "c1", cut(1, "ready"));
  await add("cut", "c2", cut(2, "approved"));
  expect(needsOf(store)).toEqual([]);
  await add("cut", "c3", cut(3, "ready"));
  expect(needsOf(store)).toHaveLength(1);
  store.change("Put it away", (tx) => tx.patch("project", PROJECT, { archived: true }));
  expect(needsOf(store)).toEqual([]);
});

it("says how much of what he approved is spent, whichever month it was in", async () => {
  const store = await film();
  expect(spendingLine(store)).toBe("");
  await add("approval", "asked", approval({}));
  expect(spendingLine(store)).toBe("");
  await add("approval", "open", approval({ status: "approved", spentCenticredits: 1250, reservedCenticredits: 600, expiresAt: "2030-02-01T00:00:00Z" }));
  await add("approval", "over", approval({ status: "approved", spentCenticredits: 3000, expiresAt: "2020-01-01T00:00:00Z" }));
  const line = "12.5 of 40 approved credits spent, 6 credits set aside";
  expect(spendingLine(store, new Date("2029-12-31"))).toBe(line);
  expect(spendingLine(store, new Date("2030-01-01"))).toBe(line);
  // It ran out, but the credits of a job nobody has settled are still held.
  expect(spendingLine(store, new Date("2031-01-01"))).toBe(line);
});

it("keeps dollars and credits apart, whoever they went to", async () => {
  const store = await film();
  await add("shot", "shot", shot);
  await add("approval", "credits", approval({ status: "approved", capCenticredits: 2000, spentCenticredits: 600 }));
  await add("approval", "dollars", approval({ provider: "fal", status: "approved", capCenticredits: 1000, spentCenticredits: 123, reservedCenticredits: 50 }));
  expect(spendingLine(store)).toBe("6 of 20 approved credits spent. $1.23 of $10.00 approved spent, $0.50 set aside");
  await add("approval", "ask", approval({ provider: "fal", capCenticredits: 250 }));
  await add("job", "one", paidJob({}));
  await add("job", "other", paidJob({ provider: "fal", reservedCenticredits: 75 }));
  const said = needsOf(store).map(({ text, about }) => `${text}: ${about}`).join("\n");
  expect(said).toContain("Approve $2.50");
  expect(said).toContain("6 credits and $0.75 held");
});
