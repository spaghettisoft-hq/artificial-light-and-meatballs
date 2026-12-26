// The check before the shoot, on the wall and in a scene. The worker is this test.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { chainIn, stillOf } from "../production/chain";
import { sceneMark } from "../production/scene-mark";
import { type DataOf, type EditableKind, type EntityOf, type InspectFinding, newId, previsMark, type PrevisSpec } from "../protocol";
import { App } from "../shell/App";
import { listenForKeys, runCommand } from "../shell/commands";
import { go, here, projectHref } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { drawingsFor } from "../production/stills";
import { openFilm, PROJECT, settled } from "../test/film";

const SPEC: PrevisSpec = { version: 1, shot: { width: 1280, height: 720, fps: 24, frames: 96, framing: { size: "WS" } }, assets: [] };
const [KITCHEN, PORCH, B1, B2, S1, S2] = Array.from({ length: 6 }, () => newId()) as [string, string, string, string, string, string];
let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let stop: () => void;

const file = (more: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({ sha256: newId(), name: "a", mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });
async function add<K extends EditableKind>(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await film.studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const change = (id: string, patch: object) => film.studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: 99, patch: { ...patch } }] }, { type: "agent", name: "worker" });
const scene = (id = KITCHEN): EntityOf<"scene"> => store.get("scene", id) ?? expect.fail("The scene is gone.");
const shot = (id: string): EntityOf<"shot"> => store.get("shot", id) ?? expect.fail("The shot is gone.");
const jobs = (type: string) => [...film.studio.entities.values()].filter((one): one is EntityOf<"job"> => one.kind === "job" && one.data.type === type);

let count = 0;
/** A still of a shot, drawn from what it follows at this moment. */
async function draw(id: string): Promise<string> {
  const [drawing] = drawingsFor(store, PROJECT, [shot(id)], [newId()]);
  const assetId = newId();
  await add("asset", assetId, file(), null);
  await add("take", drawing!.takeId, { shotId: id, number: ++count, assetId, recipe: drawing!.recipe, status: "ready" });
  return drawing!.takeId;
}
/** What the worker answers to the newest check. */
async function answer(findings: InspectFinding[], more: object = {}): Promise<void> {
  await waitFor(() => expect(jobs("inspect").at(-1)?.data.status).toBe("queued"));
  const job = jobs("inspect").at(-1)!;
  const marks = Object.fromEntries((job.data.input.sceneIds as string[]).map((id) => [id, sceneMark(store, scene(id))]));
  await change(job.id, { status: "succeeded", result: { findings, marks, ...more } });
}

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLImageElement.prototype.decode ??= async () => undefined;
  HTMLElement.prototype.setPointerCapture ??= () => undefined;
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  stop = listenForKeys();
  count = 0;
  const [k1, k2] = [newId(), newId()];
  film = await openFilm([
    {
      id: KITCHEN, title: "The kitchen", action: "Dana cooks.", setId: "room",
      previs: { mode: "keyframe", spec: SPEC, assetId: "clip", keyframeAssetIds: [k1, k2], keyframeFrames: [0, 48], mark: previsMark(SPEC) },
      beats: [{ id: B1, speaker: "Dana", line: "Soup.", advance: { type: "frames", frames: 48 } }, { id: B2, speaker: "Dana", line: "Again.", advance: { type: "frames", frames: 48 } }],
    },
    { id: PORCH, title: "The porch", action: "Evening." },
  ]);
  store = film.store;
  store.projectOnScreen = PROJECT;
  await add("set", "room", { name: "The kitchen", category: "location", description: "", notes: "", referenceAssetIds: [] });
  for (const id of [k1, k2]) await add("asset", id, file({ origin: "render" }), null);
  await add("asset", "clip", file({ origin: "render", media: "video", mime: "video/mp4", frames: 96, fps: 24 }), null);
  for (const [id, beatId, order] of [[S1, B1, "a0"], [S2, B2, "a1"]] as const) await add("shot", id, { sceneId: KITCHEN, order, beatIds: [beatId], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
  await draw(S1);
  await draw(S2);
});
afterEach(async () => {
  cleanup();
  stop();
  await settled(store);
  store.close();
});

async function open(id = KITCHEN): Promise<ReturnType<typeof within>> {
  go(projectHref(PROJECT, { scene: id, open: "scene" }, "rough-cut"));
  render(<StoreProvider store={store}><App /></StoreProvider>);
  return within(await screen.findByRole("region", { name: "Before the shoot" }));
}
const list = (panel: ReturnType<typeof within>) => panel.queryAllByRole("listitem").map((item: HTMLElement) => item.textContent);

it("checks a scene for nothing with one press, and says what it found where it is, with one press for each", async () => {
  const panel = await open();
  expect(panel.getByRole("status").textContent).toBe("Check it before the shoot");
  await userEvent.click(panel.getByRole("button", { name: "Check it before the shoot" }));
  await waitFor(() => expect(jobs("inspect")).toHaveLength(1));
  expect([jobs("inspect")[0]?.data.input, jobs("inspect")[0]?.data.paid]).toEqual([{ sceneIds: [KITCHEN] }, undefined]);
  expect(panel.getByRole("status").textContent).toBe("Checking 0%");
  const still = stillOf(store, shot(S2))?.data.assetId ?? "";
  const about = { sceneId: KITCHEN, beatId: B2 };
  await answer([
    { id: "cameraInWall", code: "cameraInWall", severity: "error", message: "The camera goes through the back wall on frames 0–12. Pick a longer lens.", sceneId: KITCHEN },
    { id: "bars", code: "blackBorders", severity: "error", message: "Still 2 has black bars at the top and the bottom.", ...about, assetId: still, fix: { kind: "rechain", label: "Re-chain Still 2", ...about, shotId: S2 } },
    { id: "key", code: "missingKeyframe", severity: "warn", message: "A line has no frame in 3D.", ...about, fix: { kind: "addKeyframe", label: "Add keyframe", ...about } },
    { id: "eyes", code: "notLookedAt", severity: "info", message: "Nobody looked." },
  ]);
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("3 things to see to before the shoot."));
  // What ALM can't do for him has no button. Each has a word, and not only a color.
  expect(list(panel)).toEqual(["FixThe camera goes through the back wall on frames 0–12. Pick a longer lens.", "FixStill 2 has black bars at the top and the bottom.Re-chain Still 2", "LookA line has no frame in 3D.Add keyframe", "NoteNobody looked."]);

  const [takes, before] = [store.list("take", PROJECT).length, JSON.stringify(stillOf(store, shot(S2)))];
  await userEvent.click(panel.getByRole("button", { name: "Re-chain Still 2" }));
  await waitFor(() => expect(jobs("draw")).toHaveLength(1));
  const { shotId, recipe } = jobs("draw")[0]?.data.input as { shotId: string; recipe: DataOf<"take">["recipe"] };
  expect([shotId, chainIn(recipe)?.still, chainIn(recipe)?.master?.takeId, recipe.referenceAssetIds]).toEqual([S2, 2, stillOf(store, shot(S1))?.id, [scene().data.previs?.keyframeAssetIds?.[1]]]);
  expect((await panel.findByRole("button", { name: "On its way" })).matches(":disabled")).toBe(true);
  expect(JSON.stringify(stillOf(store, shot(S2)))).toBe(before);
  expect(store.list("take", PROJECT).length).toBeGreaterThanOrEqual(takes);

  // The film goes on showing its stills, and only the frames are made again.
  await userEvent.click(panel.getByRole("button", { name: "Add keyframe" }));
  await waitFor(() => expect(jobs("previs")).toHaveLength(1));
  expect(jobs("previs")[0]?.data.input).toEqual({ spec: SPEC, sceneId: KITCHEN, mode: "keyframe", keyframeFrames: [0, 48] });
  expect(scene().data.previs?.mode).toBe("keyframe");
});

it("says by itself that a still is behind once the first one is another, and draws it again after that one", async () => {
  const panel = await open();
  expect(list(panel)).toEqual([]);
  const first = await draw(S1);
  await waitFor(() => expect(list(panel)).toEqual(["LookStill 2 is from before Still 1 changed.Re-chain Still 2"]));
  expect(jobs("inspect"), "Nobody had to ask.").toEqual([]);
  await userEvent.click(panel.getByRole("button", { name: "Re-chain Still 2" }));
  await waitFor(() => expect(jobs("draw")).toHaveLength(1));
  expect(chainIn((jobs("draw")[0]?.data.input as { recipe: DataOf<"take">["recipe"] }).recipe)?.master?.takeId).toBe(first);
  await waitFor(() => expect(list(panel)).toEqual([]));
});

it("keeps what was found about one still while another one is behind", async () => {
  const panel = await open();
  await draw(S1);
  await waitFor(() => expect(list(panel)).toEqual(["LookStill 2 is from before Still 1 changed.Re-chain Still 2"]));
  await userEvent.click(panel.getByRole("button", { name: "Check it before the shoot" }));
  const stale = (shotId: string, message: string): InspectFinding => ({ id: `staleStill/${shotId}`, code: "staleStill", severity: "warn", message, sceneId: KITCHEN, fix: { kind: "rechain", label: "Draw it again", sceneId: KITCHEN, shotId } });
  await answer([stale(S1, "Still 1 was drawn before this scene changed."), stale(S2, "Still 2 was drawn before Still 1 changed.")]);
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("2 things to see to before the shoot."));
  expect(list(panel)).toEqual(["LookStill 2 is from before Still 1 changed.Re-chain Still 2", "LookStill 1 was drawn before this scene changed.Draw it again"]);
});

it("forgets a clean check once somebody in the scene looks different", async () => {
  const panel = await open();
  await add("character", "dana", { name: "Dana", description: "Forty", notes: [], wardrobe: "An apron", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
  await userEvent.click(panel.getByRole("button", { name: "Check it before the shoot" }));
  await answer([]);
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("Nothing is in the way of the shoot."));
  await change("dana", { wardrobe: "A raincoat" });
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("This scene has changed since it was checked."));
});

it("has the shot in 3D filmed first when that is what changed", async () => {
  const spec: PrevisSpec = { ...SPEC, shot: { ...SPEC.shot, framing: { size: "CU" } } };
  await change(KITCHEN, { previs: { ...scene().data.previs, spec } });
  const panel = await open();
  await waitFor(() => expect(list(panel)).toEqual(["Look2 stills are from before the shot in 3D changed.Re-render 3D"]));
  await userEvent.click(panel.getByRole("button", { name: "Re-render 3D" }));
  await waitFor(() => expect(jobs("previs")).toHaveLength(1));
  expect((await panel.findByRole("button", { name: "Rendering 3D" })).matches(":disabled")).toBe(true);
  // The worker puts it there, and now the stills can follow.
  await change(KITCHEN, { previs: { ...scene().data.previs, mark: previsMark(spec) } });
  await change(jobs("previs")[0]?.id ?? "", { status: "succeeded", result: { assetId: "clip", diagnostics: [] } });
  await userEvent.click(await panel.findByRole("button", { name: "Re-chain 2 stills" }));
  await waitFor(() => expect(jobs("draw").map(({ data }) => data.input.shotId)).toEqual([S1, S2]));
});

it("forgets what was said about a scene that is another one by now", async () => {
  const panel = await open();
  await userEvent.click(panel.getByRole("button", { name: "Check it before the shoot" }));
  await answer([]);
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("Nothing is in the way of the shoot."));
  await change(KITCHEN, { frameAssetId: "clip" });
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("This scene has changed since it was checked."));
  await userEvent.click(panel.getByRole("button", { name: "Check it again" }));
  await waitFor(() => expect(jobs("inspect")).toHaveLength(2));
  await change(jobs("inspect")[1]?.id ?? "", { status: "failed", error: "That scene isn’t in ALM any more." });
  await waitFor(() => expect(panel.getByRole("status").textContent).toBe("That scene isn’t in ALM any more.Try again"));
});

it("offers a model on this computer when there is one that can look", async () => {
  film.studio.settings = { ...film.studio.settings, models: [{ vendor: "anthropic", model: "m", state: "ready" }, { vendor: "ollama", model: "llava:13b", state: "ready" }] };
  await store.settings.load();
  const panel = await open();
  await userEvent.click(panel.getByRole("button", { name: "Check it before the shoot" }));
  await answer([]);
  await userEvent.click(await panel.findByRole("button", { name: "Have Ollama look too" }));
  await waitFor(() => expect(jobs("inspect")).toHaveLength(2));
  expect(jobs("inspect")[1]?.data.input).toEqual({ sceneIds: [KITCHEN], provider: "ollama" });
  await answer([], { lookedBy: "llava:13b" });
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("Nothing is in the way"));
  expect(panel.queryByRole("button", { name: "Have Ollama look too" })).toBeNull();
});

it("changes nothing about an approved scene, and says what to do first", async () => {
  await draw(S1);
  await change(KITCHEN, { status: "approved" });
  const panel = await open();
  const again = await panel.findByRole("button", { name: "Re-chain Still 2" });
  expect(again.matches(":disabled")).toBe(true);
  const before = JSON.stringify([...film.studio.entities.values()]);
  await userEvent.click(again);
  await settled(store);
  expect(JSON.stringify([...film.studio.entities.values()])).toBe(before);
  // Looking is fine, because it changes nothing.
  expect(panel.getByRole("button", { name: "Check it before the shoot" }).matches(":disabled")).toBe(false);
  await userEvent.click(panel.getByRole("button", { name: "Set it to Revise" }));
  await waitFor(() => expect(panel.getByRole("button", { name: "Re-chain Still 2" }).matches(":disabled")).toBe(false));
});

it("checks the whole rough cut from the wall, and goes to the first thing it found", async () => {
  await draw(S1);
  go(projectHref(PROJECT, {}, "rough-cut"));
  render(<StoreProvider store={store}><App /></StoreProvider>);
  const card = within(await screen.findByRole("article", { name: "The kitchen" }));
  expect(await card.findByText("Still 2 is from before Still 1 changed.")).toBeTruthy();
  expect(card.getByRole("button", { name: "Re-chain Still 2" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Check the stills" }));
  // The porch has no picture yet, so there is nothing of it to check.
  await waitFor(() => expect(jobs("inspect")[0]?.data.input).toEqual({ sceneIds: [KITCHEN] }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Checking" }).disabled).toBe(true);
  await answer([{ id: "small", code: "tooSmall", severity: "warn", message: "Still 1 is only 320 × 180 pixels.", sceneId: KITCHEN }]);
  await userEvent.click(await screen.findByRole("button", { name: "2 to see to" }));
  await waitFor(() => expect(here()).toMatchObject({ kind: "project", at: { scene: KITCHEN, open: "scene" } }));
  runCommand("check-stills");
  await waitFor(() => expect(jobs("inspect")).toHaveLength(2));
});

it("draws the stills of a scene from its frames in 3D, the first one first", async () => {
  await change(KITCHEN, { previs: { ...scene().data.previs, mode: "previs-3d" } });
  await open();
  const looks = within(await screen.findByRole("region", { name: "How the scene looks" }));
  await userEvent.click(await looks.findByRole("button", { name: "Draw stills from its frames" }));
  await waitFor(() => expect(jobs("draw")).toHaveLength(2));
  const recipes = jobs("draw").map(({ data }) => (data.input as { takeId: string; recipe: DataOf<"take">["recipe"] }));
  expect(recipes.map(({ recipe }) => chainIn(recipe)?.still)).toEqual([1, 2]);
  expect(chainIn(recipes[1]!.recipe)?.master?.takeId).toBe(recipes[0]?.takeId);
});
