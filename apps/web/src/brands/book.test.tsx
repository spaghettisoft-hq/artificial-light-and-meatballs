import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProductPage from "../products/ProductPage";
import { productAt } from "../products/products";
import { type DataOf, newId } from "../protocol";
import { go } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { openForEdit } from "./versions";

let store: Store;

async function open(more: Partial<DataOf<"brand">>, isUsed = true, percy: Partial<DataOf<"character">> = {}): Promise<void> {
  const studio = new FakeStudio();
  const kit = { name: "Radio", version: 1, logoAssetIds: [], colors: [{ name: "Red", hex: "#CC0000" }], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more };
  const film = { type: "commercial", title: "The window", stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false, brandId: "radio" };
  const gail = { name: "Gail", description: "", likeness: "fictional", referenceAssetIds: [], sheet: [], notes: [], wardrobe: "", mannerisms: "" };
  const make = (kind: string, id: string, data: object) => ({ op: "create" as const, kind, id, projectId: null, data });
  await studio.write({ label: "Seed", ops: [make("brand", "radio", kit), make("character", "gail", gail), make("character", "percy", { ...gail, name: "Percy", ...percy }), ...(isUsed ? [make("project", "film", film)] : [])] } as Parameters<FakeStudio["write"]>[0]);
  store = await Store.open({ database: `book-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await vi.waitFor(() => expect(store.get("character", "gail")).toBeDefined());
  go("/products/radio");
  render(<StoreProvider store={store}><ProductPage /></StoreProvider>);
}

const now = () => productAt(store, "radio")!.kit.data;

beforeEach(() => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
});
afterEach(() => {
  cleanup();
  store.close();
});

describe("the book of a workspace", () => {
  it("says how far it goes, and what he takes back is gone and not empty", async () => {
    await open({});
    await userEvent.click(await screen.findByRole("button", { name: "a rating" }));
    await userEvent.click(screen.getByRole("button", { name: "PG" }));
    await userEvent.type(await screen.findByRole("textbox", { name: "Add something that is never shown" }), "Smoking, guns{Enter}");
    expect(now().tone).toEqual({ rating: "PG", never: ["Smoking", "guns"] });
    expect(screen.getByRole("button", { name: "PG" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "PG" }));
    // An empty rating would hide the one above it.
    expect(now().tone).toEqual({ never: ["Smoking", "guns"] });
  });

  it("asks about its files behind the intro and outro, and lights nothing up", async () => {
    await open({ outro: { text: "Over." }, sonicAssetIds: [], castIds: ["percy"], look: "Wool felt." }, true, { likeness: "parodyPending" });
    const ask = await screen.findByRole("region", { name: "Before a film with these goes out" });
    const isAfter = (one: Element | null) => one !== null && (one.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect([".workspace-projects", '[data-chapter="end"]', ".kit-cast"].map((where) => isAfter(document.querySelector(where)))).toEqual([true, true, false]);
    expect(within(ask).getByRole("button", { name: "All of this is ours, use it" }).className).not.toContain("primary");
  });

  it("keeps a tagline he is still writing, and sets the first under its name", async () => {
    await open({ taglines: ["Tune in."] });
    expect((await screen.findByText("Tune in.", { selector: ".kit-front-line" })).textContent).toBe("Tune in.");
    await userEvent.type(screen.getByRole("textbox", { name: "Add a tagline" }), "Stay tuned");
    cleanup();
    render(<StoreProvider store={store}><ProductPage /></StoreProvider>);
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Add a tagline" })).value).toBe("Stay tuned");
  });

  it("ends with its first end card until he makes another one the outro, and loses none", async () => {
    await open({ endCards: [{ text: "Goodbye." }, { text: "Good night." }] });
    const ends = () => within(screen.getByRole("region", { name: "Intro and outro" }));
    await screen.findByRole("region", { name: "Intro and outro" });
    await userEvent.click(ends().getByRole("button", { name: "More for this end card" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Make it the outro", hidden: true }));
    expect(now().outro).toEqual({ text: "Good night." });
    expect(now().endCards).toEqual(expect.arrayContaining([{ text: "Goodbye." }, { text: "Good night." }]));
    await userEvent.click(ends().getByRole("button", { name: "Take the outro out" }));
    await waitFor(() => expect(now().endCards).toEqual([{ text: "Goodbye." }]));
    expect(now().outro).toBeUndefined();
  });

  it("has a new outro among the end cards too, where the cut finds it", async () => {
    await open({});
    await userEvent.click(await screen.findByRole("button", { name: "an intro or an outro" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Write an outro" }), "Good night.{Enter}");
    expect(now()).toMatchObject({ outro: { text: "Good night." }, endCards: [{ text: "Good night." }] });
  });

  it("starts the next version without what he took out", async () => {
    await open({ intro: { text: "Hello." } });
    act(() => void openForEdit(store, "radio", { intro: null }, "Take out the intro"));
    expect(now().version).toBe(2);
    expect("intro" in now()).toBe(false);
  });

  it("goes to an older version and back with its cast on the page", async () => {
    await open({ castIds: ["gail"] });
    act(() => void openForEdit(store, "radio", { voice: "Dry." }));
    await userEvent.click(await screen.findByRole("button", { name: "Version 2. See other versions" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Version 1", hidden: true }));
    expect(screen.queryByRole("button", { name: "Add somebody" })).toBeNull();
    // It had no voice then, so there is no heading for one.
    expect(screen.queryByRole("region", { name: "Voice" })).toBeNull();
    act(() => go("/products/radio"));
    expect(screen.getByRole("button", { name: "Add somebody" })).toBeDefined();
  });

  it("has its cast, whom he picks from the library", async () => {
    await open({}, false);
    await userEvent.click(await screen.findByRole("button", { name: "its cast" }));
    await userEvent.click(screen.getByRole("button", { name: "Add somebody" }));
    await userEvent.click(await screen.findByRole("button", { name: /Gail/, hidden: true }));
    expect(now().castIds).toEqual(["gail"]);
    await userEvent.click(screen.getByRole("button", { name: "Take Gail out of the cast" }));
    expect(now().castIds).toEqual([]);
  });
});
