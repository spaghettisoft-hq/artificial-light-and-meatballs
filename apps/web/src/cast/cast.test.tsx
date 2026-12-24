import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SCRATCH_VOICES } from "../../../../engines/voice/voices";
import { newId } from "../protocol";
import { go } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { filmsWithCharacter } from "./appearances";
import Cast from "./Cast";
import { addToCast } from "./casting";
import { castIn, uncastIn } from "./parts";
import { characterWords, promptText } from "./prompt";
import { VOICES } from "./voices";

let store: Store;
let studio: FakeStudio;
const OWNER = { type: "owner", name: "Director" } as const;
const person = { name: "Marco", description: "Runs the pass", notes: [], wardrobe: "Chef’s whites", mannerisms: "", referenceAssetIds: [], likeness: "parodyPending" };

const show = () =>
  render(
    <StoreProvider store={store}>
      <Cast />
    </StoreProvider>,
  );

beforeEach(async () => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  studio = new FakeStudio();
  const project = { type: "commercial", title: "Lunch", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
  const beat = { sceneId: "s", order: "a0", speaker: "MARCO (V.O.)", line: "Hands.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] };
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "character", id: "marco", projectId: null, data: person },
      { op: "create", kind: "project", id: "lunch", projectId: null, data: project },
      { op: "create", kind: "beat", id: "b", projectId: "lunch", data: beat },
    ],
  });
  store = await Store.open({ database: `cast-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await waitFor(() => expect(store.hasProject("lunch")).toBe(true));
  go("/cast/marco");
});

afterEach(() => {
  cleanup();
  store.close();
  go("/");
});

it("adds a note with Return, is ready for the next, and shows both in every prompt", async () => {
  show();
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Add a note about Marco" });
  await userEvent.type(field, "Full mustache{Enter}thin at the sides{Enter}");
  expect(field.value).toBe("");
  expect(store.get("character", "marco")?.data.notes.map(({ text, author }) => [text, author.name])).toEqual([
    ["Full mustache", "Director"],
    ["thin at the sides", "Director"],
  ]);
  expect(document.querySelector(".prompt-words p")?.textContent?.trim()).toBe("Marco. Runs the pass. Full mustache. thin at the sides. Wears: Chef’s whites.");
});

it("keeps a half-written note through a crash", async () => {
  const page = show();
  await userEvent.type(await screen.findByRole("textbox", { name: "Add a note about Marco" }), "Half a tho");
  // The page goes away without the field ever losing focus.
  page.unmount();
  show();
  expect(await screen.findByDisplayValue("Half a tho")).toBeDefined();
  expect(store.get("character", "marco")?.data.notes).toEqual([]);
});

it("signs off only when a person means it", async () => {
  show();
  const button = await screen.findByRole("button", { name: /Sign off Marco/ });
  await userEvent.click(button);
  expect(store.get("character", "marco")?.data.likeness).toBe("parodyPending");
  await userEvent.pointer({ keys: "[MouseLeft>]", target: button });
  await waitFor(() => expect(store.get("character", "marco")?.data.likeness).toBe("parodySigned"));
});

it("finds films by a linked character, or by the name an imported script has", () => {
  const marco = store.get("character", "marco");
  expect(marco && filmsWithCharacter(store, marco)).toEqual(["lunch"]);
});

it("writes prompt words as he said them, once each, with a full stop", () => {
  const notes = [{ id: "n", text: "“Never the hat.”", author: OWNER, at: "" }];
  expect(promptText(characterWords({ ...person, notes, wardrobe: "", mannerisms: "Points\nwith the spoon!" }))).toBe(
    "Marco. Runs the pass. “Never the hat.” Mannerisms: Points. with the spoon!",
  );
});

it("offers exactly the voices the worker can speak with", () => {
  expect(VOICES.map(({ voiceId, name }) => [voiceId, name])).toEqual(SCRATCH_VOICES.map(({ id, name }) => [id, name]));
});

it("casts whoever speaks in a script, ready for a note, and leads back to the film", async () => {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "beat", id: "b2", projectId: "lunch", data: { sceneId: "s", order: "a1", speaker: "Gail", line: "Behind.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } }] });
  go("/p/lunch/production?f=40");
  go("/cast");
  show();
  // Marco is in the cast under this name already, whatever the script writes after it.
  expect(await screen.findByRole("button", { name: "Cast Gail" })).toBeDefined();
  expect(screen.queryByRole("button", { name: /Cast MARCO/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Cast Gail" }));
  expect(document.activeElement).toBe(await screen.findByRole("textbox", { name: "Add a note about Gail" }));
  const gail = store.list("character").find(({ data }) => data.name === "Gail");
  expect(store.get("beat", "b2")?.data.characterId).toBe(gail?.id);
  store.undo();
  expect(store.get("beat", "b2")?.data.characterId).toBeUndefined();
});

it("goes back to the frame he came from", async () => {
  go("/p/lunch/production?f=40");
  go("/cast/marco");
  show();
  expect((await screen.findByRole("link", { name: "Lunch" })).getAttribute("href")).toBe("/p/lunch/production?f=40");
});

const gail = (over: object) => ({ ...person, name: "Gail", description: "", wardrobe: "", likeness: "fictional", ...over });
const line = (over: object) => ({ sceneId: "s", order: "a1", speaker: "Gail", line: "Behind.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...over });
async function add(kind: string, id: string, data: object, projectId: string | null = "lunch"): Promise<void> {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data: { ...data } }] });
}

it("leaves another film's lines with the character they have there", async () => {
  await add("project", "dinner", { type: "commercial", title: "Dinner", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, null);
  await add("character", "hers", gail({ description: "Only in Dinner" }), "dinner");
  await add("beat", "d1", line({}), "dinner");
  await add("beat", "l1", line({}));
  await waitFor(() => expect(store.get("beat", "l1") && store.get("beat", "d1") && store.get("character", "hers")).toBeTruthy());
  addToCast(store, "Gail");
  expect(store.get("beat", "l1")?.data.characterId).toBeTruthy();
  expect(store.get("beat", "d1")?.data.characterId).toBeUndefined();
});

it("casts somebody again after their character was deleted, and the lines go along", async () => {
  await add("character", "old", gail({}), null);
  await add("beat", "l1", line({ characterId: "old" }));
  await waitFor(() => expect(store.get("beat", "l1")).toBeTruthy());
  store.change("Delete character", (tx) => tx.delete("old"));
  expect(uncastIn(store, store.list("beat"))).toEqual(["Gail"]);
  addToCast(store, "Gail");
  const made = store.list("character").find(({ data }) => data.name === "Gail");
  expect(store.get("beat", "l1")?.data.characterId).toBe(made?.id);
  expect(uncastIn(store, store.list("beat"))).toEqual([]);
});

it("counts somebody who does something without a word as in the picture", async () => {
  await add("character", "g", gail({}), null);
  await add("beat", "l1", line({ characterId: "g", line: "", action: "Gail sets down a report" }));
  await add("beat", "l2", line({ speaker: "Narrator", line: "", action: "The report lies there" }));
  await waitFor(() => expect(store.get("beat", "l2")).toBeTruthy());
  const beats = store.list("beat").filter(({ id }) => id !== "b");
  expect(castIn(store, beats).map(({ id }) => id)).toEqual(["g"]);
});
