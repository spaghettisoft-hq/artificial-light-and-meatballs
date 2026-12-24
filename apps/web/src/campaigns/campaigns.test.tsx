import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureIdea } from "../home/capture";
import { IdeaBox } from "../home/IdeaBox";
import { kitOf } from "../kit/kit-of";
import { goalForIdea } from "../products/for-idea";
import ProductPage from "../products/ProductPage";
import { moveTo, productAt } from "../products/products";
import { NO_FILTER, shelvesOf } from "../products/shelves";
import { type DataOf, newId } from "../protocol";
import { go, here } from "../shell/router";
import { undoCommands } from "../shell/undo";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { campaignsOf, makeCampaign, putIn, readCampaign, removeCampaign } from "./campaigns";

let store: Store;
const kit = (name: string, more: Partial<DataOf<"brand">> = {}) => ({ name, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more });
const film = (title: string, more: Partial<DataOf<"project">> = {}) => ({ type: "commercial", title, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false, ...more });
const product = (id: string) => productAt(store, id)!;
const show = (page: React.ReactNode) => render(<StoreProvider store={store}>{page}</StoreProvider>);

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  const studio = new FakeStudio();
  const make = (kind: string, id: string, data: object) => ({ op: "create" as const, kind, id, projectId: null, data });
  await studio.write({
    label: "Seed",
    ops: [
      make("brand", "radio", kit("Radio", { voice: "Dry.", look: "Felt.", tone: { rating: "R", swearing: "free" } })),
      make("brand", "kettle", kit("Kettle", { voice: "Hot." })),
      make("campaign", "grandma", { name: "Talk to your Grandma", productId: "radio", tone: { rating: "PG" } }),
      make("campaign", "regulars", { name: "Regulars", productId: "radio" }),
      make("project", "a", film("The window", { brandId: "radio", campaignId: "grandma" })),
      make("project", "b", film("Ten PM", { brandId: "radio" })),
    ],
  } as Parameters<FakeStudio["write"]>[0]);
  store = await Store.open({ database: `campaigns-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await vi.waitFor(() => expect(store.hasProject("b") && store.hasProject("a")).toBe(true));
  go("/");
});
afterEach(() => {
  cleanup();
  store.close();
});

describe("a campaign from one sentence", () => {
  it.each([
    ["Talk to your Grandma: PG, nobody smokes or swears", { name: "Talk to your Grandma", brief: "PG, nobody smokes or swears", rating: "PG" }],
    ["Regulars – PG-13 and very loud", { name: "Regulars", brief: "PG-13 and very loud", rating: "PG-13" }],
    ["Summer", { name: "Summer", brief: "" }],
    ["Two men in a garage, and neither can read a map.", { name: "Two men in a garage", brief: "Two men in a garage, and neither can read a map." }],
    ["Push-to-talk", { name: "Push-to-talk", brief: "" }],
  ])("reads %s", (sentence, read) => expect(readCampaign(sentence)).toEqual(read));

  it("starts nothing when he only leaves the line, and keeps his words", async () => {
    go("/products/kettle");
    const page = show(<ProductPage />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Start a campaign" }), "Boil: G");
    await userEvent.tab();
    expect(campaignsOf(store, "kettle")).toEqual([]);
    page.unmount();
    show(<ProductPage />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Start a campaign" }).value).toBe("Boil: G");
  });

  it("starts it on the workspace's page and opens it", async () => {
    go("/products/kettle");
    show(<ProductPage />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Start a campaign" }), "Boil: G, for everybody{Enter}");
    const [made] = campaignsOf(store, "kettle");
    expect(made?.data).toMatchObject({ name: "Boil", brief: "G, for everybody", tone: { rating: "G" } });
    expect(here()).toEqual({ kind: "page", page: "products", item: made?.id });
  });
});

describe("a campaign's page", () => {
  const open = () => {
    go("/products/grandma");
    show(<ProductPage />);
  };
  const own = () => store.get("campaign", "grandma")!.data;

  it("shows what it takes from the workspace, and what he changes here stays here", async () => {
    open();
    const taken = within(await screen.findByRole("region", { name: "From Radio" }));
    expect(taken.getByText("Dry.")).toBeDefined();
    await userEvent.click(taken.getByRole("button", { name: "Change voice here" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Voice" }));
    await userEvent.keyboard("Warm.");
    await waitFor(() => expect(own().voice).toBe("Warm."));
    expect(product("radio").kit.data.voice).toBe("Dry.");
    expect(kitOf(store, store.get("project", "a")?.data)).toMatchObject({ voice: "Warm.", from: { voice: "campaign" } });
    await userEvent.click(screen.getByRole("button", { name: "Use Radio’s" }));
    expect(own().voice).toBeUndefined();
    expect(within(screen.getByRole("region", { name: "From Radio" })).getByText("Dry.")).toBeDefined();
  });

  it("starts its own cast from the usual one, without somebody he deleted", async () => {
    act(() => void store.change("Cast", (tx) => {
      const gail: DataOf<"character"> = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
      tx.create("character", { id: "gail", projectId: null, data: gail });
      tx.patch("brand", "radio", { castIds: ["gone", "gail"] });
    }));
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Change cast here" }));
    expect(own().castIds).toEqual(["gail"]);
  });

  it("has its own rating and the workspace's swearing, and gives its own back", async () => {
    open();
    const pg = await screen.findByRole("button", { name: "PG" });
    expect(pg.getAttribute("data-above")).toBeNull();
    expect(screen.getByRole("button", { name: "Swearing: Everybody swears as they like" })).toBeDefined();
    await userEvent.click(pg);
    expect(own().tone).toBeUndefined();
    expect(screen.getByRole("button", { name: "R" }).getAttribute("data-above")).toBe("");
  });
});

describe("where a project belongs", () => {
  it("leaves its campaign when it goes to another workspace, and one undo brings both back", async () => {
    await act(() => moveTo(store, ["a"], product("kettle")));
    expect(store.get("project", "a")?.data).toMatchObject({ brandId: "kettle" });
    expect(store.get("project", "a")?.data.campaignId).toBeUndefined();
    act(() => void store.undo());
    expect(store.get("project", "a")?.data).toMatchObject({ brandId: "radio", campaignId: "grandma" });
  });

  it("is narrowed to one campaign", () => {
    const films = shelvesOf(store, store.list("project"), { ...NO_FILTER, product: "radio", campaign: "grandma" }).flatMap((shelf) => shelf.films);
    expect(films.map(({ id }) => id)).toEqual(["a"]);
  });

  it("is guessed from his words, and never a campaign of another workspace", () => {
    expect(goalForIdea(store, "A Radio ad, a grandma's first message").campaign?.id).toBe("grandma");
    expect(goalForIdea(store, "A Radio ad about talking").campaign).toBeUndefined();
    expect(goalForIdea(store, "Kettle, for grandma").campaign).toBeUndefined();
    expect(goalForIdea(store, "Radio, regulars", { id: "radio", campaignId: null }).campaign).toBeUndefined();
    go("/products/regulars");
    expect(goalForIdea(store, "Two men and a ladder")).toMatchObject({ product: { id: "radio" }, campaign: { id: "regulars" } });
  });

  it("says so in the idea box, and he changes it in one step", async () => {
    show(<IdeaBox />);
    await userEvent.type(screen.getByRole("textbox", { name: "A new idea" }), "Radio: grandma finds the button");
    await userEvent.click(await screen.findByRole("button", { name: "What it is for: for Radio, Talk to your Grandma" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Radio, Regulars", hidden: true }));
    expect(screen.getByRole("button", { name: "What it is for: for Radio, Regulars" })).toBeDefined();
  });

  it("is still for the campaign he was on when he takes the idea back", async () => {
    go("/products/regulars");
    const sheet = show(<IdeaBox />);
    await userEvent.type(screen.getByRole("textbox", { name: "A new idea" }), "Two men and a ladder{Enter}");
    sheet.unmount();
    act(() => void undoCommands(store).find(({ id }) => id === "undo")?.run());
    go("/");
    show(<IdeaBox />);
    expect(await screen.findByRole("button", { name: "What it is for: for Radio, Regulars" })).toBeDefined();
  });

  it("is not one he put away, also when he comes from a project in it", () => {
    act(() => void store.change("Away", (tx) => tx.patch("campaign", "grandma", { archived: true })));
    go("/p/a");
    expect(goalForIdea(store, "Another one")).toMatchObject({ product: { id: "radio" } });
    expect(goalForIdea(store, "Another one").campaign).toBeUndefined();
  });

  it("is in the project that is made", () => {
    const id = captureIdea(store, { text: "Hello", type: "image", links: [], files: [], hasWriters: false, product: product("radio"), campaign: store.get("campaign", "regulars") });
    expect(store.get("project", id ?? "")?.data).toMatchObject({ brandId: "radio", campaignId: "regulars" });
  });
});

it("puts a campaign with projects away, and deletes one without", () => {
  const [regulars, grandma] = campaignsOf(store, "radio");
  removeCampaign(store, regulars!, product("radio"));
  expect(store.get("campaign", "regulars")).toBeUndefined();
  removeCampaign(store, grandma!, product("radio"));
  expect(store.get("campaign", "grandma")?.data.archived).toBe(true);
  expect(campaignsOf(store, "radio")).toEqual([]);
  act(() => putIn(store, ["a"], null));
  expect(store.get("project", "a")?.data.campaignId).toBeUndefined();
  expect(makeCampaign(store, "radio", "  ")).toBeNull();
});
