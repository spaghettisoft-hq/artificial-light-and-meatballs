import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type DataOf, type Entity, newId } from "../protocol";
import { stillRecipe } from "../production/drawing";
import { needsOf } from "../home/needs";
import { App } from "../shell/App";
import { CameraLine } from "./CameraLine";
import { listenForKeys } from "../shell/commands";
import { go, projectHref } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";

const MOD = /Mac/.test(navigator.userAgent) ? "Meta" : "Control";
let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let stop: () => void;

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  HTMLImageElement.prototype.decode ??= async () => undefined;
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  stop = listenForKeys();
  film = await openFilm([
    { id: "s1", title: "The sofa", action: "Three of them.", beats: [{ id: "b1", speaker: "Host", line: "How did it start?" }] },
    { id: "s2", title: "The porch", action: "Evening.", beats: [{ id: "b2", speaker: "Host", line: "So how does it work?" }] },
  ]);
  store = film.store;
  await studio([["shot", "shot1", { sceneId: "s1", order: "a0", beatIds: ["b1"], title: "", camera: "Medium shot, eye level", prompt: "", characterIds: [], params: {}, frames: 96 }]]);
  await drawn("t1", 1);
});
afterEach(() => {
  cleanup();
  stop();
  store.close();
});

/** What the studio or the worker makes. */
async function studio(made: [kind: string, id: string, data: object, projectId?: string | null][]): Promise<void> {
  await film.studio.write({ label: "Seed", ops: made.map(([kind, id, data, projectId = PROJECT]) => ({ op: "create", kind, id, projectId, data: { ...data } })) });
  await waitFor(() => expect(made.every(([kind, id]) => store.get(kind as Entity["kind"], id))).toBe(true));
}
async function patch(ops: [id: string, fields: object][]): Promise<string> {
  const id = newId();
  await film.studio.write({ id, label: "Closer on the host", ops: ops.map(([each, fields]) => ({ op: "patch", id: each, baseRev: film.studio.entities.get(each)?.rev ?? 0, patch: { ...fields } })) });
  return id;
}
async function drawn(id: string, number: number, params: object = {}): Promise<void> {
  const file: Partial<DataOf<"asset">> = { sha256: newId(), name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  const shot = store.get("shot", "shot1")!;
  const recipe = stillRecipe(store, shot);
  await studio([["asset", `${id}-file`, file, null], ["take", id, { shotId: "shot1", number, assetId: `${id}-file`, recipe: { ...recipe, params: { ...recipe.params, ...params } }, status: "ready" }], ["job", `${id}-job`, { type: "draw", input: {}, status: "succeeded", attempt: 1 }]]);
}

async function openWall(): Promise<void> {
  go(projectHref(PROJECT, {}, "rough-cut"));
  render(<StoreProvider store={store}><App /></StoreProvider>);
  await screen.findByRole("article", { name: "The sofa" });
}
const card = (name: string) => within(screen.getByRole("article", { name }));
const line = (name: string) => card(name).getByRole<HTMLTextAreaElement>("textbox", { name: `What should change in ${name}` });
const picture = () => screen.getByRole("button", { name: "Open The sofa" }).querySelector("img")?.getAttribute("src") ?? "";
const notes = () => [...film.studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === "crew" ? [one] : []));

it("walks, opens, types and sends with the keyboard, and goes on without waiting", async () => {
  await openWall();
  const cards = document.querySelectorAll<HTMLElement>("[data-card]");
  cards[0]?.focus();
  await userEvent.keyboard("{Enter}");
  expect(document.activeElement).toBe(line("The sofa"));
  await userEvent.keyboard("closer on the host{Enter}");
  expect(document.activeElement).toBe(cards[0]);
  expect(line("The sofa").value).toBe("");
  await waitFor(() => expect(notes().map(({ data }) => data.input)).toEqual([{ prompt: "closer on the host", context: { ask: "scene", sceneId: "s1" } }]));
  expect(card("The sofa").getByRole("status").textContent).toMatch(/Next in line|Waiting|Reading/);
  cards[1]?.focus();
  await userEvent.keyboard("{Enter}at night{Enter}");
  await waitFor(() => expect(notes()).toHaveLength(2));
});

it("still has half a note after the page is gone", async () => {
  await openWall();
  await userEvent.type(line("The sofa"), "he should lean in li");
  cleanup();
  store.close();
  store = await film.reload();
  await waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  await openWall();
  expect(line("The sofa").value).toBe("he should lean in li");
  expect(line("The porch").value).toBe("");
});

/** The crew's answer to a note, in the steps the worker takes. */
async function answered(): Promise<void> {
  await userEvent.type(line("The sofa"), "closer{Enter}");
  await waitFor(() => expect(notes()).toHaveLength(1));
  await patch([["shot1", { pickedTakeId: "t1" }]]);
  const change = await patch([["b1", { line: "How?" }], ["shot1", { camera: "Close-up, eye level", pickedTakeId: null }]]);
  await patch([[notes()[0]!.id, { status: "succeeded", result: { reply: "Closer on the host.", changeIds: [change], places: [] } }]]);
  await waitFor(() => expect(store.get("beat", "b1")?.data.line).toBe("How?"));
  await drawn("t2", 2, { over: "t1" });
  await screen.findByText("Closer on the host.");
  await waitFor(() => expect(picture() + document.querySelector(".frame-next")?.getAttribute("src")).toContain(store.get("asset", "t2-file")?.data.sha256));
}
const isBack = () =>
  waitFor(() => {
    expect([store.get("beat", "b1")?.data.line, store.get("shot", "shot1")?.data.camera, store.get("shot", "shot1")?.data.pickedTakeId]).toEqual(["How did it start?", "Medium shot, eye level", "t1"]);
    expect(screen.queryByText("Closer on the host.")).toBeNull();
  });

it("takes back the words and the drawing with one press", async () => {
  await openWall();
  await answered();
  await userEvent.click(card("The sofa").getByRole("button", { name: "Undo" }));
  await isBack();
});

it("takes back both with one Cmd+Z, which goes past the worker's own housekeeping", async () => {
  await openWall();
  await answered();
  document.querySelector<HTMLElement>("[data-card]")?.focus();
  await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
  await isBack();
});

it("swaps to the drawing before and back, and asks nothing on Home about drawings", async () => {
  await openWall();
  await answered();
  await userEvent.click(card("The sofa").getByRole("button", { name: "Use the drawing before this one" }));
  expect(store.get("shot", "shot1")?.data.pickedTakeId).toBe("t1");
  expect(store.get("take", "t1")?.data.status).toBe("ready");
  await userEvent.click(await card("The sofa").findByRole("button", { name: "Use the newer drawing" }));
  expect(store.get("shot", "shot1")?.data.pickedTakeId).toBe("t2");
  await patch([["shot1", { pickedTakeId: null }]]);
  await waitFor(() => expect(store.get("shot", "shot1")?.data.pickedTakeId).toBeUndefined());
  expect(needsOf(store).map(({ text }) => text).filter((text) => /take/i.test(text))).toEqual([]);
});

it("changes the camera and draws it once, when he is done choosing", async () => {
  await openWall();
  const drawings = () => [...film.studio.entities.values()].filter((one) => one.kind === "job" && one.data.type === "draw" && one.data.status === "queued");
  await userEvent.click(card("The sofa").getByRole("button", { name: "Camera: Medium shot, eye level" }));
  await userEvent.click(screen.getByRole("radio", { name: "Tight", hidden: true }));
  await userEvent.click(screen.getByRole("radio", { name: "Low", hidden: true }));
  expect(store.get("shot", "shot1")?.data.camera).toBe("Tight close-up, low angle");
  expect(drawings()).toHaveLength(0);
  // Nothing in a popover takes focus here, because this browser draws none.
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Camera, in words", hidden: true }), { key: "Enter" });
  await waitFor(() => expect(drawings()).toHaveLength(1));
});

it("hears once about a camera whose words he finished with Return", async () => {
  const chosen: string[] = [];
  render(<StoreProvider store={store}><CameraLine scene={store.get("scene", "s1")!} onChosen={(camera) => chosen.push(camera)} /></StoreProvider>);
  await userEvent.click(screen.getByRole("button", { name: /^Camera:/ }));
  const words = screen.getByRole("textbox", { name: "Camera, in words", hidden: true });
  fireEvent.input(words, { target: { value: "From above" } });
  fireEvent.keyDown(words, { key: "Enter" });
  // As a browser does once the panel is gone.
  fireEvent(document.querySelector("[popover]")!, Object.assign(new Event("toggle"), { newState: "closed", oldState: "open" }));
  expect(chosen).toEqual(["From above"]);
});

it("draws the camera he picks while another drawing is on its way, once that one is there", async () => {
  await openWall();
  const drawings = () => [...film.studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === "draw" && one.id !== "t1-job" ? [one] : []));
  const pick = async (name: string) => {
    await userEvent.click(card("The sofa").getByRole("button", { name: /^Camera:/ }));
    await userEvent.click(screen.getByRole("radio", { name, hidden: true }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Camera, in words", hidden: true }), { key: "Enter" });
  };
  await pick("Tight");
  await waitFor(() => expect(drawings()).toHaveLength(1));
  await pick("Wide");
  await pick("Low");
  await new Promise((done) => setTimeout(done, 50));
  expect(drawings()).toHaveLength(1);
  const [first] = drawings();
  await patch([[first!.id, { status: "succeeded", result: { assetId: "t1-file" } }]]);
  await waitFor(() => expect(drawings()).toHaveLength(2));
  expect((drawings()[1]?.data.input as { recipe: { prompt: string } }).recipe.prompt).toContain("Wide shot, low angle");
});

it("has no line for the crew in an approved scene, and Enter opens the stage there", async () => {
  await patch([["s1", { status: "approved" }]]);
  await waitFor(() => expect(store.get("scene", "s1")?.data.status).toBe("approved"));
  await openWall();
  expect(card("The sofa").queryByRole("textbox", { name: /What should change/ })).toBeNull();
  document.querySelector<HTMLElement>("[data-card]")?.focus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(location.search).toContain("open"));
});
