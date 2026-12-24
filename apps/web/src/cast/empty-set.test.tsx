import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { emptySetWords } from "../production/place-picture";
import { newId } from "../protocol";
import { go } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import Sets from "./Sets";

let store: Store;
let studio: FakeStudio;
const PLACE = { name: "Late-night set", category: "location", description: "Two armchairs.", notes: "", referenceAssetIds: [], seating: "Percy on the left." };
const picture = (id: string) => ({ op: "create" as const, kind: "asset", id, projectId: "film", data: { sha256: id, name: `${id}.png`, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { poster: id } } });
const place = () => store.get("set", "set")!;
const jobs = () => [...studio.entities.values()].filter((one) => one.kind === "job").map(({ data }) => (data as { type: string; input: object }));

beforeEach(async () => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  studio = new FakeStudio();
  const film = { type: "commercial", title: "Gail", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "project", id: "film", projectId: null, data: film }, { op: "create", kind: "set", id: "set", projectId: "film", data: PLACE }, ...["first", "second"].map(picture)] });
  store = await Store.open({ database: `sets-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await waitFor(() => expect(store.hasProject("film")).toBe(true));
  go("/sets/set");
  render(<StoreProvider store={store}><Sets /></StoreProvider>);
});
afterEach(() => {
  cleanup();
  store.close();
});

it("draws a place with nobody in it, and he says yes, has another one, or neither", async () => {
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Who is where" }).value).toBe("Percy on the left.");
  await userEvent.click(await screen.findByRole("button", { name: "Draw it empty" }));
  await waitFor(() => expect(jobs()).toMatchObject([{ type: "place", input: { setId: "set" } }]));

  const drew = (id: string) => act(() => void store.change("Drew it", (tx) => tx.patch("set", "set", { emptyAssetId: id, emptyFrom: emptySetWords(store, place()) })));
  drew("first");
  expect(screen.getByText(/^Drawing it with nobody in it/)).toBeDefined();
  const job = [...studio.entities.values()].find((one) => one.kind === "job")!;
  await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { status: "succeeded", result: { assetId: "first" } } }] }, { type: "system", name: "Worker" });
  await screen.findByText("Every drawing here follows it.");
  // What there is to see is on top, with no empty box above it.
  expect(screen.getByRole("img", { name: "Late-night set with nobody in it" })).toBeDefined();
  expect(document.querySelector(".references-lead")).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Use it" }));
  expect(place().data.referenceAssetIds).toEqual(["first"]);
  expect(screen.getByText("This is what the place looks like.")).toBeDefined();
  // His yes holds, whatever the words say by now, and until he takes the next one.
  act(() => void store.edit("set", "set", "description", "Two stools.", "Two armchairs."));
  expect(screen.getByText("This is what the place looks like.")).toBeDefined();
  drew("second");
  expect(screen.getByText("Your own picture goes along, and not this one.")).toBeDefined();
  await userEvent.click(screen.getByRole("button", { name: "Use it" }));
  expect(place().data.referenceAssetIds).toEqual(["second", "first"]);
});

it("says so when the words are newer than the drawing", async () => {
  act(() => void store.change("Drew it", (tx) => tx.patch("set", "set", { emptyAssetId: "first", emptyFrom: "Something else." })));
  expect(await screen.findByText(/You have changed the words since/)).toBeDefined();
  expect(screen.queryByRole("button", { name: "Use it" })).toBeNull();
  expect(screen.getByRole("button", { name: "Draw it again" })).toBeDefined();
});
