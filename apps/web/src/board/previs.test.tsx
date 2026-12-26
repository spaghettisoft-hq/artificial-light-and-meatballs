// A scene in rough 3D, from the switch to the stills on its lines. The worker is this test.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFilm } from "../film";
import { type DataOf, type EntityOf, newId, type PrevisDiagnostic, previsMark, previsSpec } from "../protocol";
import { App } from "../shell/App";
import { listenForKeys, runCommand } from "../shell/commands";
import { go, projectHref } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import { filmIn3d, showAs, starterSpec } from "./previs";

let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let stop: () => void;

const file = (id: string, more: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({ sha256: id, name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "render", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });
type Made = [kind: string, id: string, data: object];
async function studio(...made: Made[]): Promise<void> {
  await film.studio.write({ label: "Seed", ops: made.map(([kind, id, data]) => ({ op: "create", kind, id, projectId: ["asset", "set"].includes(kind) ? null : PROJECT, data: { ...data } })) });
  await waitFor(() => expect(made.every(([kind, id]) => store.get(kind as EntityOf<"scene">["kind"], id))).toBe(true));
}

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLImageElement.prototype.decode ??= async () => undefined;
  HTMLElement.prototype.setPointerCapture ??= () => undefined;
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  stop = listenForKeys();
  film = await openFilm([
    { id: "s1", title: "The kitchen", action: "Dana sits at the table.", frameAssetId: "still", setId: "kitchen", beats: [
      { id: "b1", speaker: "Dana", line: "How did it start?", advance: { type: "frames", frames: 40 } },
      { id: "b2", speaker: "Moe", line: "Badly.", advance: { type: "frames", frames: 30 }, gapFrames: 6 },
    ] },
    { id: "s2", title: "The porch", action: "Evening." },
  ]);
  store = film.store;
  store.projectOnScreen = PROJECT;
  await studio(["asset", "still", file("still")], ["set", "kitchen", { name: "The kitchen", category: "location", description: "", notes: "", referenceAssetIds: [] }]);
});
afterEach(async () => {
  cleanup();
  stop();
  await settled(store);
  store.close();
});

const scene = (id = "s1"): EntityOf<"scene"> => store.get("scene", id) ?? expect.fail("The scene is gone.");
const previs = (id = "s1") => scene(id).data.previs;
const jobs = () => [...film.studio.entities.values()].filter((one): one is EntityOf<"job"> => one.kind === "job" && one.data.type === "previs").sort((a, b) => (a.id < b.id ? -1 : 1));
const pictures = (id = "s1") => {
  const entities = [...film.studio.entities.values()];
  return buildFilm(entities, { projectId: PROJECT }).segments.filter(({ sceneId }) => sceneId === id).map(({ picture, ...one }) => [picture.type, "assetId" in picture ? picture.assetId : undefined, one.frames]);
};
const change = (id: string, patch: object) => film.studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: 99, patch: { ...patch } }] }, { type: "agent", name: "worker" });

/** What the worker does with the newest job, as `apps/worker/src/jobs/previs.ts` does it. */
async function work(diagnostics: PrevisDiagnostic[] = []): Promise<string> {
  await waitFor(() => expect(jobs().at(-1)?.data.status).toBe("queued"));
  const job = jobs().at(-1) ?? expect.fail();
  const { spec, sceneId, keyframeFrames } = job.data.input as { spec: NonNullable<ReturnType<typeof previs>>["spec"]; sceneId: string; keyframeFrames: number[] };
  const clip = `clip-${newId()}`;
  const stills = keyframeFrames.map((frame) => `${clip}-${frame}`);
  await studio(["asset", clip, file(clip, { media: "video", mime: "video/mp4", frames: spec.shot.frames, fps: spec.shot.fps, derived: { poster: `${clip}-poster` } })], ...stills.map((id): Made => ["asset", id, file(id)]));
  const now = film.studio.entities.get(sceneId)?.data as DataOf<"scene">;
  if (now.previs && previsMark(now.previs.spec) === previsMark(spec)) await change(sceneId, { previs: { mode: now.previs.mode, spec: now.previs.spec, assetId: clip, keyframeAssetIds: stills, keyframeFrames, diagnostics, mark: previsMark(spec) } });
  await change(job.id, { status: "succeeded", result: { assetId: clip, diagnostics } });
  return clip;
}

async function open(id = "s1"): Promise<ReturnType<typeof within>> {
  go(projectHref(PROJECT, { scene: id, open: "scene" }, "rough-cut"));
  render(<StoreProvider store={store}><App /></StoreProvider>);
  return within(await screen.findByRole("region", { name: "How the scene looks" }));
}

it("shows a scene in 3D with one press, plays the clip once it is there, and goes back with one undo", async () => {
  const panel = await open();
  expect(panel.getByRole("radio", { name: "Stills" })).toHaveProperty("checked", true);
  expect(pictures().every(([type]) => type === "still")).toBe(true);
  await userEvent.click(panel.getByRole("radio", { name: "3D Previs" }));
  expect(previs()?.mode).toBe("previs-3d");
  expect((await panel.findByRole("status")).textContent).toContain("Filming in 3D");
  await waitFor(() => expect(jobs()).toHaveLength(1));
  const [job] = jobs();
  // As long as the scene, for nothing, and with the first frame of each line.
  expect(job?.data.input).toEqual({ spec: previs()?.spec, sceneId: "s1", mode: "previs-3d", keyframeFrames: [0, 46] });
  expect([previs()?.spec.shot.frames, job?.data.paid]).toEqual([76, undefined]);
  // Nothing is worse than before while it is on its way.
  expect(pictures().every(([type]) => type === "still")).toBe(true);

  const clip = await work();
  await waitFor(() => expect(previs()?.assetId).toBe(clip));
  expect(pictures()).toEqual([["video", clip, 76]]);
  expect(await panel.findByRole("button", { name: "Film it again" })).toBeTruthy();
  // That it was filmed is no step of his.
  expect(store.undo()?.label).toBe("Show it in 3D");
  await waitFor(() => expect(panel.getByRole("radio", { name: "Stills" })).toHaveProperty("checked", true));
  await settled(store);
  expect(pictures().every(([type]) => type === "still")).toBe(true);
});

it("turns the camera and the controls one step at a time, and films it when he asks", async () => {
  const panel = await open();
  await userEvent.click(panel.getByRole("radio", { name: "3D Previs" }));
  const first = await work();
  await panel.findByRole("button", { name: "Film it again" });
  const framing = () => previs()?.spec.shot.framing;
  await userEvent.click(panel.getByRole("radio", { name: "Close-up" }));
  await userEvent.click(panel.getByRole("radio", { name: "Orbit" }));
  await userEvent.click(panel.getByRole("radio", { name: "Moe" }));
  const lens = panel.getByRole("slider", { name: "Lens" });
  for (const value of ["50", "60", "70"]) fireEvent.change(lens, { target: { value } });
  expect(framing()?.lens).toBe(35);
  fireEvent.pointerUp(lens);
  expect(framing()).toEqual({ subject: "person-2", size: "CU", lens: 70, move: "orbit" });
  expect(store.steps.filter(({ label }) => label === "Change the shot")).toHaveLength(4);
  // The film has the clip from before, and says so, until he has it filmed again.
  expect(panel.getByRole("status").textContent).toContain("The film still has the one before.");
  expect(previs()?.assetId).toBe(first);
  expect(jobs()).toHaveLength(1);
  await userEvent.click(panel.getByRole("button", { name: "Film it again" }));
  await waitFor(() => expect(jobs()).toHaveLength(2));
  const second = await work();
  await waitFor(() => expect(previs()?.assetId).toBe(second));
  await settled(store);
  expect(store.undo()?.label).toBe("Change the shot");
  await waitFor(() => expect(framing()?.lens).toBe(35));
  // Undo leaves the clip, which is of another shot now.
  await settled(store);
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("You changed the shot."));

  const controls = [{ id: "fog", label: "Fog", type: "number", min: 0, max: 1, value: 0.2 }, { id: "night", label: "At night", type: "toggle", value: false }, { id: "light", label: "Light", type: "color", value: "#ffd9a0" }, { id: "look", label: "Look", type: "choice", options: ["plain", "noir"], value: "plain" }] as const;
  await change("s1", { previs: { ...previs(), spec: { ...previs()?.spec, controls } } });
  fireEvent.change(await panel.findByRole("slider", { name: "Fog" }), { target: { value: "0.5" } });
  await waitFor(() => expect(previs()?.spec.controls?.[0]?.value).toBe(0.5));
  await userEvent.click(panel.getByRole("checkbox", { name: "At night" }));
  await userEvent.click(panel.getByRole("radio", { name: "noir" }));
  const light = panel.getByLabelText("Light");
  fireEvent.input(light, { target: { value: "#112233" } });
  expect(previs()?.spec.controls?.[2]?.value).toBe("#ffd9a0");
  light.dispatchEvent(new Event("change"));
  expect(previs()?.spec.controls?.map(({ value }) => value)).toEqual([0.5, true, "#112233", "noir"]);
  expect(previsSpec.safeParse(previs()?.spec).success).toBe(true);
});

it("says what won’t look right, and what went wrong", async () => {
  const panel = await open();
  await userEvent.click(panel.getByRole("radio", { name: "3D Previs" }));
  await work([{ kind: "outOfFrame", thing: "person-1", from: 12, to: 47, what: "Dana out of frame on frames 12–47", fix: "Pick a wider size." }]);
  const trouble = await panel.findByRole("list", { name: "What won’t look right" });
  expect(trouble.textContent).toBe("Dana out of frame on frames 12–47. Pick a wider size.");
  await userEvent.click(panel.getByRole("radio", { name: "Closer" }));
  // It was said about another shot.
  expect(panel.queryByRole("list", { name: "What won’t look right" })).toBeNull();
  await userEvent.click(panel.getByRole("button", { name: "Film it again" }));
  await waitFor(() => expect(jobs()).toHaveLength(2));
  await change(jobs().at(-1)?.id ?? "", { status: "running", progress: { fraction: 0.4 } });
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("40%"));
  await change(jobs().at(-1)?.id ?? "", { status: "failed", error: "No browser on this computer can draw in 3D." });
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("No browser on this computer can draw in 3D."));
  await userEvent.click(panel.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(jobs()).toHaveLength(3));
});

it("puts the first frame of each line on it, in one step, and only while they fit", async () => {
  const panel = await open();
  await userEvent.click(panel.getByRole("radio", { name: "3D Previs" }));
  const clip = await work();
  const stills = () => ["b1", "b2"].map((id) => store.get("beat", id)?.data.frameAssetId);
  await userEvent.click(await panel.findByRole("button", { name: "Use its frames as stills" }));
  expect(stills()).toEqual([`${clip}-0`, `${clip}-46`]);
  await userEvent.click(panel.getByRole("radio", { name: "Stills" }));
  await settled(store);
  expect(pictures().map(([type, id]) => [type, id])).toEqual([["still", `${clip}-0`], ["still", `${clip}-46`]]);
  store.undo();
  expect(store.undo()?.label).toBe("Put the 3D frames on the lines");
  expect(stills()).toEqual([undefined, undefined]);
  // A line that starts at another moment now has no frame of its own in there.
  await settled(store);
  await change("b1", { advance: { type: "frames", frames: 60 } });
  await waitFor(() => expect(panel.getByRole("status").textContent).toContain("The scene has another length now."));
  expect(panel.queryByRole("button", { name: "Use its frames as stills" })).toBeNull();
});

it("leaves an approved scene exactly as it is", async () => {
  showAs(store, scene(), "previs-3d");
  await work();
  await waitFor(() => expect(previs()?.assetId).toBeTruthy());
  await settled(store);
  await change("s1", { status: "approved" });
  await change("s2", { status: "approved" });
  await waitFor(() => expect(scene().data.status).toBe("approved"));
  const [before, steps] = [JSON.stringify(store.list("scene", PROJECT)), store.steps.length];
  const panel = await open();
  expect(panel.queryByRole("radio", { name: "Stills" })).toBeNull();
  for (const radio of panel.getAllByRole("radio")) expect(radio.closest("fieldset")?.disabled).toBe(true);
  expect(panel.queryByRole("button", { name: /Film|Use/ })).toBeNull();
  // Not by any other way either.
  for (const id of ["s1", "s2"]) {
    showAs(store, scene(id), id === "s1" ? "keyframe" : "previs-3d");
    filmIn3d(store, scene(id));
    expect(store.notice?.text).toBe("This scene is approved. Set it to Revise to change its shot.");
  }
  runCommand("show-3d");
  expect([JSON.stringify(store.list("scene", PROJECT)), store.steps.length, jobs().length]).toEqual([before, steps, 1]);
  await userEvent.click(panel.getByRole("button", { name: "Set it to Revise" }));
  expect(await panel.findByRole("radio", { name: "Stills" })).toBeTruthy();
});

it("has the card on the wall say that a scene is in 3D, with its picture", async () => {
  showAs(store, scene(), "previs-3d");
  const clip = await work();
  await waitFor(() => expect(previs()?.assetId).toBe(clip));
  go(projectHref(PROJECT, {}, "rough-cut"));
  render(<StoreProvider store={store}><App /></StoreProvider>);
  const card = within(await screen.findByRole("article", { name: "The kitchen" }));
  await waitFor(() => expect(card.getByText("In 3D")).toBeTruthy());
  expect(document.querySelector(`[data-frame="s1"] img`)?.getAttribute("src")).toBe(`/media/${clip}-poster`);
  expect(within(screen.getByRole("article", { name: "The porch" })).queryByText(/3D/)).toBeNull();
});

it("begins with what the scene says: who is in it, what they do, where it is and how it is seen", async () => {
  const [kitchen, porch] = [starterSpec(store, scene()), starterSpec(store, scene("s2"))];
  for (const spec of [kitchen, porch]) expect(previsSpec.parse(spec)).toEqual(spec);
  expect(kitchen.assets.map(({ name, source, place }) => [name, source.type === "mannequin" && source.motion, place?.facing])).toEqual([["Dana", "sit", "person-2"], ["Moe", "sit", "person-1"]]);
  expect([kitchen.room !== undefined, kitchen.shot.framing?.size, porch.room, porch.assets.map(({ name }) => name)]).toEqual([true, "WS", undefined, ["Somebody"]]);
  store.change("Direct", (tx) => {
    tx.create("shot", { projectId: PROJECT, data: { sceneId: "s2", order: "a0", beatIds: [], title: "", camera: "Close-up, slowly pushing in", prompt: "", characterIds: [], params: {}, frames: 48 } });
    tx.patch("project", PROJECT, { aspect: "9:16" });
  });
  const { shot } = starterSpec(store, scene("s2"));
  expect([shot.width, shot.height, shot.framing?.size, shot.framing?.move]).toEqual([720, 1280, "MCU", "pushIn"]);
});
