import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { digest } from "../media/digest";
import type { DataOf, Entity } from "../protocol";
import { App } from "../shell/App";
import { commandsNow, listenForKeys, runCommand } from "../shell/commands";
import { go, here, projectHref, type Spot } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import { addPicture, bibleOf, bringIn, castOpen, givePlace, recast, replacePlace } from "./cast-sets";
import { directScene } from "./direct";

const TALL_WORDS = /^9:16 safe zone\./;
let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let stop: () => void;
type Made = [kind: string, id: string, data: object, projectId?: string | null];

const file = (id: string, more: Partial<DataOf<"asset">> = {}): Made => ["asset", id, { sha256: id, name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more }, null];
const person = (id: string, name: string, more: Partial<DataOf<"character">> = {}, projectId: string | null = null): Made => ["character", id, { name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...more }, projectId];
const place = (id: string, name: string, more: Partial<DataOf<"set">> = {}, projectId: string | null = null): Made => ["set", id, { name, category: "location", description: "", notes: "", referenceAssetIds: [], ...more }, projectId];
const shot = (id: string, sceneId: string, beatIds: string[], more: Partial<DataOf<"shot">> = {}): Made => ["shot", id, { sceneId, order: id, beatIds, title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48, ...more }];

async function studio(...made: Made[]): Promise<void> {
  await film.studio.write({ label: "Seed", ops: made.map(([kind, id, data, projectId = PROJECT]) => ({ op: "create", kind, id, projectId, data: { ...data } })) });
  await waitFor(() => expect(made.every(([kind, id]) => store.get(kind as Entity["kind"], id))).toBe(true));
}

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  HTMLImageElement.prototype.decode ??= async () => undefined;
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLElement.prototype.setPointerCapture ??= () => undefined;
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  stop = listenForKeys();
  await open();
});
afterEach(async () => {
  cleanup();
  stop();
  await settled(store);
  store.close();
});

async function open(project: Partial<DataOf<"project">> = {}): Promise<void> {
  film = await openFilm([
    { id: "s1", title: "The sofa", action: "Dana waves.", frameAssetId: "still", setId: "den", beats: [{ id: "b1", speaker: "Dana", characterId: "dana", line: "How did it start?" }, { id: "b2", speaker: "Moe", line: "Badly." }] },
    { id: "s2", title: "The porch", action: "Evening.", beats: [{ id: "b3", speaker: "Dana", characterId: "dana", line: "So?" }] },
  ], project);
  store = film.store;
  await studio(file("still"), file("gail-front", { origin: "import" }), person("dana", "Dana", {}, PROJECT), person("gail", "Gail", { referenceAssetIds: ["gail-front"] }), place("den", "The den", {}, PROJECT), place("attic", "The attic"));
}

function show(spot: Spot = {}): void {
  go(projectHref(PROJECT, spot, "rough-cut"));
  render(<StoreProvider store={store}><App /></StoreProvider>);
}
const at = (): Spot => { const now = here(); return now.kind === "project" ? now.at : {}; };
const bible = async () => within(await screen.findByRole("region", { name: "Cast & Sets" }));
const director = () => screen.findByRole("region", { name: /^Direct / });
const boxes = () => document.querySelectorAll(".alm-stage-frame .framing-box");
const guide = () => screen.queryByRole("img", { name: TALL_WORDS });
/** Everything the film is made of, as it is now. */
const contents = () => JSON.stringify((["project", "scene", "beat", "shot", "take"] as const).flatMap((kind) => store.list(kind)).map(({ id, rev, data }) => [id, rev, data]));
const approve = async (id: string) => {
  await film.studio.write({ label: "Ready", ops: [{ op: "patch", id, baseRev: 1, patch: { status: "approved" } }] });
  await waitFor(() => expect(store.get("scene", id)?.data.status).toBe("approved"));
};

it("has everybody and every place of the film over its scenes, and says what is still open", async () => {
  show();
  const row = await bible();
  expect(row.getByRole("link", { name: "Dana" }).getAttribute("href")).toBe("/cast/dana");
  expect(row.getByRole("link", { name: "The den" }).getAttribute("href")).toBe("/sets/den");
  expect(row.getByRole("button", { name: "Choose who plays Moe" }).textContent).toContain("Nobody yet");
  expect(row.getByRole("button", { name: "Choose a set for 1 scene" })).toBeTruthy();
  // Whom only the library has isn't in this film.
  expect(row.queryByText("Gail")).toBeNull();
  // It is there with the shots too, and not over a scene that is open.
  await userEvent.click(screen.getByRole("radio", { name: "Shots" }));
  expect((await bible()).getByRole("link", { name: "Dana" })).toBeTruthy();
});

it("leads to the card of somebody new, and has no picture put with somebody who is blocked", async () => {
  await studio(person("kim", "Kim", { stage: "mockup" }, PROJECT), person("rex", "Rex", { likeness: "blocked" }, PROJECT));
  store.change("Cast", (tx) => tx.patch("project", PROJECT, { casting: [{ role: "Kim", characterId: "kim" }] }));
  show();
  const row = await bible();
  expect(row.getByRole("link", { name: /^Rex/ }).textContent).toContain("Do not use");
  expect(row.queryByLabelText("Picture of Rex")).toBeNull();
  addPicture(store, PROJECT, { kind: "character", id: "rex" }, new File(["x"], "x.png", { type: "image/png" }));
  expect(store.uploads.incoming()).toHaveLength(0);
  await userEvent.click(row.getByRole("button", { name: "Meet Kim" }));
  expect(at()).toMatchObject({ view: "casting", card: "kim" });
});

it("has somebody from the library play a part, picked right there", async () => {
  show();
  await userEvent.click((await bible()).getByRole("button", { name: "Choose who plays Moe" }));
  await userEvent.click(await screen.findByRole("button", { name: "Gail", hidden: true }));
  await waitFor(() => expect(store.get("beat", "b2")?.data).toMatchObject({ speaker: "Gail", characterId: "gail" }));
  expect(store.get("project", PROJECT)?.data.casting).toEqual([{ role: "Moe", characterId: "gail" }]);
  expect(bibleOf(store, PROJECT)).toMatchObject({ people: ["dana", "gail"], open: [] });
});

it("swaps somebody in every open scene, leaves an approved one alone, and lets nobody in who is blocked", async () => {
  await studio(person("rex", "Rex", { likeness: "blocked" }));
  await approve("s2");
  const before = contents();
  recast(store, PROJECT, store.get("character", "dana")!, "rex");
  castOpen(store, PROJECT, "Moe", "rex");
  bringIn(store, PROJECT, "rex");
  expect(contents()).toBe(before);
  expect(store.notice?.text).toContain("Do not use");
  const approved = () => JSON.stringify([store.get("scene", "s2")?.data, store.get("beat", "b3")?.data]);
  const asApproved = approved();
  recast(store, PROJECT, store.get("character", "dana")!, "gail");
  expect([store.get("beat", "b1")?.data.characterId, store.get("scene", "s2")?.data.status, approved()]).toEqual(["gail", "approved", asApproved]);
  expect(store.get("project", PROJECT)?.data.casting).toEqual([{ role: "Dana", characterId: "gail" }]);
  expect(store.notice?.text).toBe("One approved scene keeps Dana. Set it to Revise to change that.");
  expect(bibleOf(store, PROJECT).people).toEqual(["gail", "dana"]);
  // Nothing is left to change, so nothing does.
  const [steps, after] = [store.steps.length, contents()];
  recast(store, PROJECT, store.get("character", "dana")!, "gail");
  expect([store.steps.length, contents()]).toEqual([steps, after]);
  await settled(store);
  expect(approved()).toBe(asApproved);
});

it("keeps somebody who was only made up for the film while an approved scene has them", async () => {
  await studio(person("kim", "Kim", { stage: "mockup" }, PROJECT));
  store.change("Cast", (tx) => {
    tx.patch("project", PROJECT, { casting: [{ role: "Kim", characterId: "kim" }] });
    for (const id of ["b2", "b3"]) tx.patch("beat", id, { speaker: "Kim", characterId: "kim" });
    tx.patch("scene", "s2", { status: "approved" });
  });
  recast(store, PROJECT, store.get("character", "kim")!, "gail");
  expect([store.get("beat", "b2")?.data.characterId, store.get("beat", "b3")?.data.characterId, store.get("character", "kim")?.data.name]).toEqual(["gail", "kim", "Kim"]);
  expect(store.get("project", PROJECT)?.data.casting).toEqual([{ role: "Kim", characterId: "gail" }]);
  store.change("Revise", (tx) => tx.patch("scene", "s2", { status: "revise" }));
  recast(store, PROJECT, store.get("character", "kim")!, "gail");
  expect([store.get("beat", "b3")?.data.characterId, store.get("character", "kim")]).toEqual(["gail", undefined]);
});

it("puts another set in every open scene, and leaves an approved one alone", async () => {
  await studio(shot("shot1", "s1", ["b1", "b2"], { setId: "den" }));
  givePlace(store, ["s2"], "den");
  expect(store.get("scene", "s2")?.data.setId).toBe("den");
  await settled(store);
  const rev = store.get("scene", "s2")!.rev;
  await film.studio.write({ label: "Ready", ops: [{ op: "patch", id: "s2", baseRev: rev, patch: { status: "approved" } }] });
  await waitFor(() => expect(store.get("scene", "s2")?.data.status).toBe("approved"));
  show();
  await userEvent.click((await bible()).getByRole("button", { name: "Change The den" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "A set you have instead", hidden: true }));
  await userEvent.click(await screen.findByRole("button", { name: "The attic", hidden: true }));
  await waitFor(() => expect(store.get("scene", "s1")?.data.setId).toBe("attic"));
  expect([store.get("shot", "shot1")?.data.setId, store.get("scene", "s2")?.data]).toMatchObject(["attic", { setId: "den", status: "approved" }]);
  expect(store.notice?.text).toContain("One approved scene keeps The den");
  // Nothing is left to change, so nothing does.
  const steps = store.steps.length;
  replacePlace(store, PROJECT, store.get("set", "den")!, "attic");
  givePlace(store, ["s1", "s2"], "den");
  expect(store.steps).toHaveLength(steps);
});

it("keeps a picture of their own as a reference, and one of a person as a photo", async () => {
  show();
  const row = await bible();
  await userEvent.upload(row.getByLabelText("Picture of Dana"), new File(["dana"], "dana.png", { type: "image/png" }));
  await waitFor(() => expect(store.get("character", "dana")?.data.referenceAssetIds).toHaveLength(1));
  const mine = () => store.get("asset", store.get("character", "dana")?.data.referenceAssetIds[0]);
  await waitFor(() => expect(mine()?.data).toMatchObject({ origin: "upload", photoOfPerson: true }));
  expect(mine()?.projectId).toBe(PROJECT);
  // It is only ever something to look at, and never how they look.
  expect(store.get("character", "dana")?.data.sheet).toBeUndefined();
  await userEvent.upload(row.getByLabelText("Picture of The den"), new File(["den"], "den.png", { type: "image/png" }));
  await waitFor(() => expect(store.get("set", "den")?.data.referenceAssetIds).toHaveLength(1));
  const den = store.get("asset", store.get("set", "den")?.data.referenceAssetIds[0]);
  expect(den?.data.photoOfPerson).toBeUndefined();
});

it("takes no picture out of a private film to somebody every film has", async () => {
  store.change("Private", (tx) => tx.patch("project", PROJECT, { workspace: "private" }));
  addPicture(store, PROJECT, { kind: "character", id: "gail" }, new File(["x"], "x.png", { type: "image/png" }));
  expect(store.uploads.incoming()).toHaveLength(0);
  expect(store.notice?.text).toContain("This film is Private");
  // Whoever is only in this film stays in it, and so does the file.
  addPicture(store, PROJECT, { kind: "character", id: "dana" }, new File(["x"], "x.png", { type: "image/png" }));
  addPicture(store, PROJECT, { kind: "set", id: "den" }, new File(["y"], "y.png", { type: "image/png" }));
  expect(store.uploads.incoming()).toMatchObject([{ projectId: PROJECT }, { projectId: PROJECT }]);
  await waitFor(() => expect(store.uploads.incoming()).toHaveLength(0));
  expect(store.list("asset", PROJECT).map(({ data }) => [data.name, data.workspace]).sort()).toEqual([["x.png", "private"], ["y.png", "private"]]);
});

it("doesn't make a photo of a drawing the studio had already", async () => {
  const bytes = new File(["drawn"], "again.png", { type: "image/png" });
  film.studio.addMedia("Drawn", "image/png", "drawn", { id: "drawn", sha256: await digest(bytes), projectId: PROJECT });
  await waitFor(() => expect(store.get("asset", "drawn")).toBeDefined());
  addPicture(store, PROJECT, { kind: "character", id: "dana" }, bytes);
  await waitFor(() => expect(store.get("character", "dana")?.data.referenceAssetIds).toEqual(["drawn"]));
  await settled(store);
  expect(store.get("asset", "drawn")?.data).not.toHaveProperty("photoOfPerson");
  expect(store.notice).toBeNull();
});

it("directs the camera of an open scene on the same stage, and goes back to the scene", async () => {
  show({ scene: "s1", open: "scene" });
  await userEvent.click(await screen.findByRole("button", { name: "Direct camera" }));
  const panel = within(await director());
  // It had no shot, so it has one now.
  const [made] = store.list("shot", PROJECT);
  expect(made?.data).toMatchObject({ sceneId: "s1" });
  expect(at()).toMatchObject({ scene: "s1", open: "direct", shot: made?.id });
  await waitFor(() => expect(boxes()).toHaveLength(2));
  const stage = document.querySelector(".alm-stage-frame");
  const strip = document.querySelector(".strip")?.firstElementChild;

  fireEvent.keyDown(screen.getByRole("group", { name: /^Where the camera starts/ }), { key: "ArrowRight" });
  expect(store.get("beat", "b1")?.data.move).toBeTruthy();
  fireEvent.input(panel.getByRole("textbox", { name: "Gesture" }), { target: { value: "looks up" } });
  await waitFor(() => expect(store.get("beat", "b1")?.data.gesture).toBe("looks up"));
  const pause = panel.getByRole("slider", { name: "Pause before this line" });
  fireEvent.change(pause, { target: { value: "2" } });
  fireEvent.pointerUp(pause);
  await waitFor(() => expect(store.get("beat", "b1")?.data.gapFrames).toBe(48));

  await userEvent.click(panel.getByRole("button", { name: "Back to the scene" }));
  expect(await screen.findByRole("article", { name: "The sofa" })).toBeTruthy();
  expect(at()).toMatchObject({ scene: "s1", open: "scene" });
  expect(at().shot).toBeUndefined();
  expect(boxes()).toHaveLength(0);
  // The picture and the strip never went away.
  expect(document.querySelector(".alm-stage-frame")).toBe(stage);
  expect(document.querySelector(".strip")?.firstElementChild).toBe(strip);
});

it("opens with D from the scene and from its card, and Escape goes back one step at a time", async () => {
  await studio(shot("shot1", "s1", ["b1"]), shot("shot2", "s1", ["b2"]));
  show({ scene: "s1", beat: "b2", open: "scene" });
  await screen.findByRole("button", { name: "Direct camera" });
  await userEvent.keyboard("d");
  // The line they were on says which shot.
  expect((await director()).getAttribute("aria-label")).toBe("Direct 1B");
  await userEvent.click(screen.getByRole("radio", { name: "1A" }));
  expect((await director()).getAttribute("aria-label")).toBe("Direct 1A");
  await userEvent.keyboard("{Escape}");
  expect(at().open).toBe("scene");
  await userEvent.keyboard("{Escape}");
  expect(at().open).toBeUndefined();
  document.querySelector<HTMLElement>('[data-card="s1"]')?.focus();
  await userEvent.keyboard("d");
  expect(await director()).toBeTruthy();
});

it("leaves an approved scene as it is, with no frames to drag", async () => {
  await studio(shot("shot1", "s1", ["b1"]));
  await approve("s1");
  await approve("s2");
  const before = contents();
  show({ scene: "s1", open: "scene" });
  await userEvent.click(await screen.findByRole("button", { name: "Direct camera" }));
  const panel = within(await director());
  expect(boxes()).toHaveLength(0);
  expect(panel.queryByRole("slider")).toBeNull();
  // One without a shot isn't given any.
  directScene(store, store.get("scene", "s2")!);
  expect(store.notice?.text).toContain("Set it to Revise");
  expect(contents()).toBe(before);
  await userEvent.click(panel.getByRole("button", { name: "Set it to Revise" }));
  await waitFor(() => expect(boxes()).toHaveLength(2));
});

it("keys act on the scene that is directed, also when the film played on into the next one", async () => {
  await studio(shot("shot1", "s1", ["b1"]), shot("shot3", "s2", ["b3"]));
  show({ scene: "s2", shot: "shot1", open: "direct" });
  expect((await director()).getAttribute("aria-label")).toBe("Direct 1A");
  await userEvent.keyboard("a");
  expect([store.get("scene", "s1")?.data.status, store.get("scene", "s2")?.data.status]).toEqual(["approved", "open"]);
});

it("lays the 9:16 guide over the picture and over the two frames, and changes nothing in the film", async () => {
  await studio(shot("shot1", "s1", ["b1"]));
  show({ scene: "s1", open: "scene" });
  const button = await screen.findByRole("button", { name: "9:16 safe zone" });
  const before = contents();
  const steps = store.steps.length;
  expect([guide(), button.getAttribute("aria-pressed")]).toEqual([null, "false"]);
  await userEvent.click(button);
  const zone = guide();
  expect(zone?.closest(".alm-stage-frame")).toBeTruthy();
  expect(zone?.style.pointerEvents).toBe("none");
  expect(zone?.textContent).toBe("Title barButtonsCaption");
  // 9:16 of a 16:9 picture is not quite a third of it.
  expect(zone?.querySelector<HTMLElement>(".safe-zone-crop")?.style.left).toBe("34.18%");
  await userEvent.keyboard("d");
  await director();
  await waitFor(() => expect(boxes()).toHaveLength(2));
  expect(guide()).toBeTruthy();
  expect(contents()).toBe(before);
  expect(store.steps).toHaveLength(steps);
  expect(zone?.querySelectorAll(".safe-zone-mask")).toHaveLength(2);
  // The same command is in Cmd+K.
  expect(commandsNow().find(({ id }) => id === "safe-zone")?.title).toBe("Toggle 9:16 safe-zone guide");
  runCommand("safe-zone");
  await waitFor(() => expect(guide()).toBeNull());
  expect(boxes()).toHaveLength(2);
});

it("shows what an app covers on a film that is 9:16 already, where nothing is cropped", async () => {
  store.close();
  await open({ aspect: "9:16" });
  show({ scene: "s1", open: "scene" });
  await userEvent.click(await screen.findByRole("button", { name: "9:16 safe zone" }));
  const zone = guide();
  expect(zone?.closest(".alm-stage-frame")).toBeTruthy();
  expect(zone?.textContent).toBe("Title barButtonsCaption");
  expect(zone?.querySelectorAll(".safe-zone-mask")).toHaveLength(0);
  const crop = zone?.querySelector<HTMLElement>(".safe-zone-crop");
  expect([crop?.style.left, crop?.style.right]).toEqual(["0%", "0%"]);
  expect(zone?.getAttribute("aria-label")).not.toContain("cropped");
  runCommand("safe-zone");
  await waitFor(() => expect(guide()).toBeNull());
});
