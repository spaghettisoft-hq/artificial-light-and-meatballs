import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openForEdit } from "../brands/versions";
import { captureIdea } from "../home/capture";
import { IdeaBox } from "../home/IdeaBox";
import { useFiles } from "../library/files";
import { NO_FILTER as NO_FILTER_FILES } from "../library/search";
import Projects from "../projects/Projects";
import { type DataOf, newId } from "../protocol";
import { listenForKeys } from "../shell/commands";
import { go, here } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { offerTag } from "../brands/LookPictures";
import { FakeStudio } from "../test/studio";
import { goalForIdea } from "./for-idea";
import { addressIn, sendForIcon, setOwnIcon } from "./icon";
import { lastWorked } from "./last-worked";
import ProductPage from "./ProductPage";
import { makeProduct, moveTo, productAt, productOf, productsOf } from "./products";
import { NO_FILTER, shelvesOf } from "./shelves";

let store: Store;
let studio: FakeStudio;
let stopKeys: () => void;

const kit = (name: string, more: Partial<DataOf<"brand">> = {}) => ({ name, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more });
const film = (title: string, more: Partial<DataOf<"project">> = {}) => ({ type: "commercial", title, stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false, ...more });
const cut = (status: "draft" | "approved") => ({ name: "Cut 01", number: 1, status, basis: {}, format: { width: 1920, height: 1080, fps: 24 }, sections: [], mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 } });
type Seed = { brands: Record<string, object>; films: Record<string, object>; more?: { kind: string; id: string; projectId: string; data: object }[] };

async function open({ brands, films, more = [] }: Seed): Promise<void> {
  studio = new FakeStudio();
  const make = (kind: string, all: Record<string, object>) => Object.entries(all).map(([id, data]) => ({ op: "create" as const, kind, id, projectId: null, data }));
  await studio.write({ label: "Seed", ops: [...make("brand", brands), ...make("project", films), ...more.map((each) => ({ op: "create" as const, ...each }))] } as Parameters<FakeStudio["write"]>[0]);
  store = await Store.open({ database: `products-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await vi.waitFor(() => expect([...Object.keys(films)].every((id) => store.hasProject(id))).toBe(true));
}

const project = (id: string) => store.get("project", id);
const nameFor = (id: string) => productOf(store, project(id))?.name;
const product = (id: string) => {
  const found = productAt(store, id);
  if (!found) throw new Error(`There is no product ${id}.`);
  return found;
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLElement.prototype.scrollIntoView ??= () => undefined;
  stopKeys = listenForKeys();
  go("/");
});
afterEach(() => {
  cleanup();
  stopKeys();
  store.close();
});

const TWO: Seed = { brands: { wt: kit("Whistle-Stop"), wt2: kit("Whistle-Stop", { version: 2, productId: "wt" }), alm: kit("ALM"), private: kit("Field Safety") }, films: { a: film("The window", { brandId: "wt" }), b: film("Ten PM", { brandId: "wt2" }), c: film("Reels", { brandId: "alm" }), d: film("Loose"), e: film("Ladder", { brandId: "private" }) } };

describe("what a kit tells the writers and the drawings", () => {
  it("has its humor and what the product is, with a picture of it in use, and offers what is missing", async () => {
    await open(TWO);
    const phone = (id: string) => ({ op: "create" as const, kind: "asset", id, projectId: null, data: { sha256: id, name: `${id}.png`, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: { poster: id } } });
    await studio.write({ label: "Pictures", ops: ["phone", "hand"].map(phone) });
    await waitFor(() => expect(store.get("asset", "hand")).toBeDefined());
    go("/products/alm");
    render(<StoreProvider store={store}><ProductPage /></StoreProvider>);
    await userEvent.click(await screen.findByRole("button", { name: "what’s funny here" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "What’s funny here" }));
    await userEvent.keyboard("Straight faces.");
    await userEvent.click(screen.getByRole("textbox", { name: "What it is" }));
    await userEvent.keyboard("A studio.");
    await userEvent.tab();
    // A film uses this kit, so his words start its next version.
    const now = () => productAt(store, "alm")!.kit;
    await waitFor(() => expect(now().data).toMatchObject({ version: 2, humor: "Straight faces.", product: "A studio." }));
    act(() => void store.change("Pictures", (tx) => tx.patch("brand", now().id, { productAssetIds: ["phone", "hand"] })));
    const names = () => screen.getAllByRole("img", { name: /^(phone|hand)\.png$/ }).map((image) => image.getAttribute("alt"));
    expect(names()).toEqual(["phone.png", "hand.png"]);
    await userEvent.click(screen.getByRole("button", { name: "More for hand.png" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Draw it like this one", hidden: true }));
    expect(names()).toEqual(["hand.png", "phone.png"]);
    await userEvent.click(screen.getByRole("button", { name: "More for hand.png" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Take it out", hidden: true }));
    expect(now().data.productAssetIds).toEqual(["phone"]);
  });
});

describe("close-ups of the look", () => {
  it("are offered on the kit's page, and go on it all together when he says so", async () => {
    const brands = { ...TWO.brands, wt2: kit("Whistle-Stop", { version: 2, productId: "wt", look: "Wool felt." }), alm: kit("ALM", { look: "Paper." }) };
    await open({ ...TWO, brands });
    const picture = (id: string, tags: string[], rights = "cleared") => ({ op: "create" as const, kind: "asset", id, projectId: null, data: { sha256: id, name: `${id}.png`, mime: "image/png", bytes: 1, media: "image", rights, origin: "upload", silentOnly: false, workspace: "studio", tags, derived: { poster: id } } });
    await studio.write({ label: "Pictures", ops: [picture("nose", [offerTag("wt")]), picture("hand", [offerTag("wt")]), picture("not-this", [offerTag("wt")], "blocked"), picture("somebody", [])] });
    await waitFor(() => expect(store.get("asset", "somebody")).toBeDefined());
    go("/products/wt");
    render(<StoreProvider store={store}><ProductPage /></StoreProvider>);
    const look = within(await screen.findByRole("region", { name: "Look" }));
    const names = () => look.getAllByRole("img").map((image) => image.getAttribute("alt"));
    expect(names()).toEqual(["hand", "nose"]);
    expect(product("wt").kit.data.lookAssetIds).toBeUndefined();
    await userEvent.click(look.getByRole("button", { name: "Use these for every drawing" }));
    // A film uses version 2, so it stays as it is until he moves it up.
    expect(product("wt").kit.data).toMatchObject({ version: 3, lookAssetIds: ["hand", "nose"] });
    const now = within(await screen.findByRole("region", { name: "Look" }));
    await now.findByText("These go along with every drawing.");
    await userEvent.click(now.getByRole("button", { name: "More for hand.png" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Take it out", hidden: true }));
    expect(product("wt").kit.data).toMatchObject({ version: 3, lookAssetIds: ["nose"] });
  });
});

describe("logos he drops on a kit together", () => {
  it.each([["that no film uses", "alm-free"], ["that a film uses, in one new version", "wt2"]])("are all in it, in his order, for a kit %s", async (_, id) => {
    await open({ ...TWO, brands: { ...TWO.brands, "alm-free": kit("Free") } });
    const logo = (name: string) => ({ op: "create" as const, kind: "asset", id: name, projectId: null, data: { sha256: name, name: `${name}.png`, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: { poster: name } } });
    await studio.write({ label: "Logos", ops: ["one", "two", "three"].map(logo) });
    await waitFor(() => expect(store.get("asset", "three")).toBeDefined());
    const before = product(id).versions.length;
    go(`/products/${product(id).id}`);
    render(<StoreProvider store={store}><ProductPage /></StoreProvider>);
    // What a kit has nothing of yet is not on the page.
    fireEvent.click(await screen.findByRole("button", { name: "a logo for films" }));
    const carried = JSON.stringify({ kind: "asset", ids: ["one", "two", "three"] });
    await act(async () => void fireEvent.drop(await screen.findByRole("region", { name: "Logos" }), { dataTransfer: { types: ["application/x-alm"], files: [], getData: () => carried } }));
    await waitFor(() => expect(product(id).kit.data.logoAssetIds).toEqual(["one", "two", "three"]));
    expect(product(id).versions.length - before).toBe(id === "wt2" ? 1 : 0);
  });
});

describe("a product", () => {
  beforeEach(() => open(TWO));

  it("is all the versions of its kit, whatever they are called", async () => {
    expect(productsOf(store).map(({ id, versions }) => [id, versions.length])).toEqual([["alm", 1], ["private", 1], ["wt", 2]]);
    act(() => void store.change("Rename one", (tx) => tx.patch("brand", "wt2", { name: "Over and out" })));
    expect(nameFor("a")).toBe("Over and out");
    expect(productAt(store, "wt2")?.id).toBe("wt");
  });

  it("stays one when its first version is deleted", () => {
    act(() => void store.change("Delete", (tx) => tx.delete("wt")));
    expect(product("wt").versions.map(({ id }) => id)).toEqual(["wt2"]);
    // The film is still pinned to the deleted version, which nobody has here any more, but that is the product's id.
    expect(nameFor("a")).toBe("Whistle-Stop");
  });

  it("needs only a name", () => {
    expect(product(makeProduct(store, "Marigold")).name).toBe("Marigold");
  });
});

describe("moving a film", () => {
  it("puts it on the newest kit of the other product, and one undo takes all of them back", async () => {
    await open(TWO);
    void moveTo(store, ["c", "d"], product("wt"));
    expect([project("c")?.data.brandId, project("d")?.data.brandId]).toEqual(["wt2", "wt2"]);
    store.undo();
    expect([nameFor("c"), nameFor("d")]).toEqual(["ALM", undefined]);
  });

  it("never repaints an approved film: it keeps its kit, there and back", async () => {
    await open({ ...TWO, more: [{ kind: "cut", id: "cut", projectId: "a", data: cut("approved") }] });
    void moveTo(store, ["a"], product("alm"));
    expect(project("a")?.data).toMatchObject({ brandId: "wt", productId: "alm" });
    expect(nameFor("a")).toBe("ALM");
    void moveTo(store, ["a"], product("wt"));
    expect(project("a")?.data.brandId).toBe("wt");
    expect(project("a")?.data.productId).toBeUndefined();
    // Its kit says what it is for, so it can't be for nothing.
    void moveTo(store, ["a", "c"], null);
    expect([nameFor("a"), nameFor("c")]).toEqual(["Whistle-Stop", undefined]);
  });

  it("waits for what is in a film before it moves it, and doesn't wait for ever", async () => {
    await open(TWO);
    const read = vi.spyOn(store, "hasProject").mockReturnValue(false);
    const moving = moveTo(store, ["c"], product("wt"));
    expect(nameFor("c")).toBe("ALM");
    read.mockRestore();
    store.say("Something arrived.");
    await moving;
    expect(project("c")?.data).toMatchObject({ brandId: "wt2" });

    vi.spyOn(store, "hasProject").mockReturnValue(false);
    await moveTo(store, ["d"], product("alm"));
    // It may be approved, so its kit is left alone.
    expect(project("d")?.data).toMatchObject({ productId: "alm" });
    expect(project("d")?.data.brandId).toBeUndefined();
  });

});

describe("the shelves", () => {
  it("go by the last work in a film, and not by its title, and what has no product is last", async () => {
    await open({ ...TWO, more: [{ kind: "scene", id: "s", projectId: "a", data: { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" } }] });
    await studio.write({ label: "Later", ops: [{ op: "patch", id: "d", baseRev: 1, patch: { title: "Loose ends" } }] });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await studio.write({ label: "Work", ops: [{ op: "patch", id: "s", baseRev: 1, patch: { title: "The kitchen" } }] });
    await vi.waitFor(() => expect(store.get("scene", "s")?.data.title).toBe("The kitchen"));
    const shelves = shelvesOf(store, store.list("project"), NO_FILTER);
    expect(shelves[0]?.films.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(shelves.at(-1)?.id).toBe("none");
    const film = project("a");
    expect(film && lastWorked(store, film) > film.updatedAt).toBe(true);
  });

  it("narrow by kind, product and title, and sort by name", async () => {
    await open(TWO);
    const all = store.list("project");
    const ids = (filter: Partial<typeof NO_FILTER>) => shelvesOf(store, all, { ...NO_FILTER, ...filter }).map(({ id, films }) => [id, films.map((each) => each.id)]);
    expect(ids({ product: "wt", sort: "name" })).toEqual([["wt", ["b", "a"]]]);
    expect(ids({ product: "none" })).toEqual([["none", ["d"]]]);
    expect(ids({ query: "wind" })).toEqual([["wt", ["a"]]]);
    expect(ids({ kind: "meme" })).toEqual([]);
    expect(ids({ sort: "name" }).map(([id]) => id)).toEqual(["alm", "private", "wt", "none"]);
  });
});

describe("a new idea", () => {
  beforeEach(() => open(TWO));

  it("is for the product he is in, then the one he names", async () => {
    expect(goalForIdea(store, "An ALM trailer").product?.name).toBe("ALM");
    // Not inside another word.
    expect(goalForIdea(store, "A filmed dog").product?.name).toBe(goalForIdea(store, "A dog").product?.name);
    expect(goalForIdea(store, "Field safety for everyone").product?.name).toBe("Field Safety");
    go("/products/alm");
    expect(goalForIdea(store, "Whistle-Stop, but louder").product?.name).toBe("ALM");
    go("/p/e");
    expect(goalForIdea(store, "A dog").product?.name).toBe("Field Safety");
  });

  it("says what it is for in the box, and he changes it in one step", async () => {
    go("/products/alm");
    render(<StoreProvider store={store}><IdeaBox /></StoreProvider>);
    await userEvent.type(screen.getByRole("textbox", { name: "A new idea" }), "A dog at the door");
    await userEvent.click(screen.getByRole("button", { name: "What it is for: for ALM" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Field Safety/, hidden: true }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "A new idea" }), { key: "Enter" });
    expect(store.list("project").find(({ data }) => data.title === "A dog at the door")?.data.brandId).toBe("private");
    // The next one often is too.
    go("/");
    expect(goalForIdea(store, "Another dog").product?.name).toBe("Field Safety");
  });
});

describe("a private workspace", () => {
  it("is one like any other: its films move, and its ideas go to the writers", async () => {
    await open(TWO);
    void moveTo(store, ["e"], product("wt"));
    expect(nameFor("e")).toBe("Whistle-Stop");
    go("/products/private");
    const page = render(<StoreProvider store={store}><IdeaBox /></StoreProvider>);
    await userEvent.type(screen.getByRole("textbox", { name: "A new idea" }), "Mind the gap");
    expect(screen.getByRole("button", { name: "What it is for: for Field Safety" })).toBeDefined();
    page.unmount();
    go("/");
    const id = captureIdea(store, { type: "commercial", links: [], files: [], hasWriters: true, text: "Hard hats", product: product("private") }) ?? "";
    expect(project(id)?.data.brandId).toBe("private");
    await vi.waitFor(() => expect([...studio.entities.values()].filter(({ kind }) => kind === "job")).toHaveLength(1));
  });
});

it("waits on a new device until ALM can tell what an idea is for", async () => {
  await open(TWO);
  const fresh = await Store.open({ database: `products-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.close();
  store = fresh;
  render(<StoreProvider store={store}><IdeaBox /></StoreProvider>);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
  await userEvent.type(field, "Field Safety week");
  fireEvent.keyDown(field, { key: "Enter" });
  expect(store.list("project")).toEqual([]);
  expect(field.value).toBe("Field Safety week");
  act(() => store.start());
  await waitFor(() => expect(store.list("project").find(({ data }) => data.title === "Field Safety week")?.data.brandId).toBe("private"));
});

describe("the page", () => {
  const show = (page = <Projects />) => render(<StoreProvider store={store}>{page}</StoreProvider>);
  const shelf = (name: string) => screen.getByRole("region", { name });
  const titles = (inside: HTMLElement = document.body) => [...inside.querySelectorAll(".cover h3")].map((each) => each.textContent);
  const many = (): Seed => ({ ...TWO, films: { ...TWO.films, ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`m${index}`, film(`Meme ${index}`, { type: "meme", brandId: "alm" })])) } });

  it("has no search row while there is little to find", async () => {
    await open(TWO);
    show();
    expect(titles(shelf("Whistle-Stop"))).toHaveLength(2);
    expect(screen.queryByRole("textbox", { name: "Find a project" })).toBeNull();
  });

  it("finds by typing after /, side by side and with the product named, and remembers the rest on this device", async () => {
    await open(many());
    const page = show();
    fireEvent.keyDown(document.body, { key: "/" });
    const field = screen.getByRole("textbox", { name: "Find a project" });
    expect(document.activeElement).toBe(field);
    await userEvent.type(field, "window");
    expect(titles()).toEqual(["The window"]);
    expect(document.querySelector(".cover-product")?.textContent).toContain("Whistle-Stop");
    await userEvent.clear(field);
    await userEvent.click(screen.getByRole("button", { name: "Kind: Everything" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Memes/, hidden: true }));
    expect(screen.queryByRole("region", { name: "Whistle-Stop" })).toBeNull();
    page.unmount();
    show();
    expect(screen.getByRole("button", { name: "Kind: Memes" })).toBeDefined();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Find a project" }).value).toBe("");
  });

  it("holds still while the crew works, and puts a new film first", async () => {
    await open({ ...TWO, films: { a: film("One", { brandId: "wt" }), b: film("Two", { brandId: "wt" }) } });
    show();
    const before = titles();
    const last = before.at(-1) === "One" ? "a" : "b";
    await act(async () => void (await studio.write({ label: "Work", ops: [{ op: "patch", id: last, baseRev: 1, patch: { idea: "More" } }] })));
    await waitFor(() => expect(project(last)?.data.idea).toBe("More"));
    expect(titles()).toEqual(before);
    act(() => void store.change("New", (tx) => tx.create("project", { projectId: null, data: film("Three", { brandId: "wt" }) as DataOf<"project"> })));
    expect(titles()).toEqual(["Three", ...before]);
  });

  it("moves several at once from the keyboard, and takes it back with one undo", async () => {
    await open(TWO);
    show();
    const link = within(shelf("Whistle-Stop")).getAllByRole("link", { name: /, Edit$/ });
    act(() => link[0]?.focus());
    await userEvent.keyboard("x{ArrowRight}x");
    const bar = screen.getByRole("region", { name: "Selected projects" });
    expect(bar.textContent).toContain("2 projects");
    await userEvent.click(within(bar).getByRole("button", { name: "Move to" }));
    // The studio's can't go to the private one.
    expect(within(bar).queryByRole("menuitem", { name: "Field Safety", hidden: true })).toBeNull();
    await userEvent.click(within(bar).getByRole("menuitemradio", { name: "ALM", hidden: true }));
    expect(titles(shelf("ALM"))).toHaveLength(3);
    expect(screen.queryByRole("region", { name: "Selected projects" })).toBeNull();
    act(() => void store.undo());
    expect(titles(shelf("Whistle-Stop"))).toHaveLength(2);
  });

  it("opens a product by the address of any version, or by the old address of a brand", async () => {
    await open(TWO);
    go("/brands/wt");
    expect(here()).toEqual({ kind: "page", page: "products", item: "wt" });
    show(<ProductPage />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Workspace name" }).value).toBe("Whistle-Stop");
    expect(titles()).toHaveLength(2);
  });

  it("shows the first version at an address of its own, and the newest at the product's", async () => {
    await open({ ...TWO, brands: { ...TWO.brands, wt: kit("Whistle-Stop", { voice: "Dry" }), wt2: kit("Whistle-Stop", { version: 2, productId: "wt", voice: "Drier" }) } });
    go("/products/wt");
    show(<ProductPage />);
    const voice = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Voice" }).value;
    expect(voice()).toBe("Drier");
    await userEvent.click(screen.getByRole("button", { name: "Version 2. See other versions" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Version 1", hidden: true }));
    expect(voice()).toBe("Dry");
    await userEvent.click(screen.getByRole("link", { name: "See version 2" }));
    act(() => go("/products/wt"));
    expect(voice()).toBe("Drier");
  });

  it("offers to delete a product only when no film has its kit, wherever the film is now", async () => {
    await open({ ...TWO, films: { c: film("Reels", { brandId: "alm" }) }, more: [{ kind: "cut", id: "cut", projectId: "c", data: cut("approved") }] });
    void moveTo(store, ["c"], product("wt"));
    go("/products/alm");
    const page = show(<ProductPage />);
    expect(screen.getByText("Nothing made for it yet.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "More for this workspace" })).toBeNull();
    page.unmount();
    go("/products/private");
    show(<ProductPage />);
    expect(screen.getByRole("button", { name: "More for this workspace" })).toBeDefined();
  });

  it("shows a product's new name at once, though no film changed", async () => {
    await open(TWO);
    show();
    await act(async () => void (await studio.write({ label: "Rename", ops: [{ op: "patch", id: "alm", baseRev: 1, patch: { name: "Meatballs" } }] })));
    expect(await screen.findByRole("region", { name: "Meatballs" })).toBeDefined();
  });

  it("picks what lies between two films on the page, and nothing behind it", async () => {
    await open({ ...TWO, films: Object.fromEntries(Array.from({ length: 14 }, (_, index) => [`f${index}`, film(`Film ${index}`, { brandId: index % 2 ? "wt" : "alm" })])) });
    show();
    await userEvent.type(screen.getByRole("textbox", { name: "Find a project" }), "Film");
    const shown = [...document.querySelectorAll<HTMLElement>("[data-film]")].map(({ dataset }) => dataset.film);
    const boxes = screen.getAllByRole("checkbox", { hidden: true });
    await userEvent.click(boxes[1] as HTMLElement);
    fireEvent.click(boxes[4] as HTMLElement, { shiftKey: true });
    const picked = [...document.querySelectorAll<HTMLElement>("[data-film][data-selected]")].map(({ dataset }) => dataset.film);
    expect(picked).toEqual(shown.slice(1, 5));
    await userEvent.clear(screen.getByRole("textbox", { name: "Find a project" }));
  });

  it("doesn't pick films behind “more” with the ones around them", async () => {
    const films = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`w${index}`, film(`Film ${index}`, { brandId: "wt" })]));
    await open({ ...TWO, films: { ...films, ...TWO.films } });
    show();
    expect(screen.getByRole("button", { name: /^\d+ more$/ })).toBeDefined();
    const all = [...document.querySelectorAll<HTMLElement>("[data-film]")];
    const boxes = screen.getAllByRole("checkbox", { hidden: true });
    await userEvent.click(boxes[0] as HTMLElement);
    fireEvent.click(boxes.at(-1) as HTMLElement, { shiftKey: true });
    expect(screen.getByRole("region", { name: "Selected projects" }).textContent).toContain(`${all.length} projects`);
    expect(all.length).toBeLessThan(14);
  });

  it("keeps the sentence while it leaves something out, though one film is left", async () => {
    await open({ ...TWO, films: { a: film("One", { brandId: "alm" }), b: film("Two", { brandId: "alm", type: "meme" }) } });
    go("/products/alm");
    show(<ProductPage />);
    await userEvent.click(screen.getByRole("button", { name: "Kind: Everything" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Memes/, hidden: true }));
    act(() => void store.change("Put away", (tx) => tx.patch("project", "b", { archived: true })));
    expect(titles()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Kind: Memes" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: /Everything/, hidden: true }));
    expect(titles()).toEqual(["One"]);
  });

  it("offers a kit every file there is, and puts a new one on it", async () => {
    await open(TWO);
    await studio.write({ label: "Files", ops: ["private", "studio"].map((workspace) => ({ op: "create" as const, kind: "asset", id: `file-${workspace}`, projectId: null, data: { sha256: `sha-${workspace}`, name: `A logo of ${workspace}.png`, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace, tags: [], derived: {} } })) });
    await waitFor(() => expect(store.get("asset", "file-private")).toBeDefined());
    go("/products/private");
    show(<ProductPage />);
    await userEvent.click(screen.getByRole("button", { name: "a logo for films" }));
    await userEvent.click(screen.getByRole("button", { name: "Add a logo" }));
    // Files from before, when private ones were kept apart, are there like all others.
    expect(screen.getAllByTitle(/^A logo of/)).toHaveLength(2);
    await userEvent.upload(screen.getByLabelText("Add new files"), new File(["a hat"], "hat.png", { type: "image/png" }));
    await waitFor(() => expect(product("private").kit.data.logoAssetIds).toHaveLength(1));
  });

  it("offers to take a film out as soon as it knows that it may", async () => {
    await open(TWO);
    const read = vi.spyOn(store, "hasProject").mockReturnValue(false);
    show();
    await userEvent.click(screen.getByRole("button", { name: "More for Reels" }));
    expect(screen.queryByRole("menuitem", { name: "Take out of ALM", hidden: true })).toBeNull();
    read.mockRestore();
    act(() => store.say("What is in it arrived."));
    expect(screen.getByRole("menuitem", { name: "Take out of ALM", hidden: true })).toBeDefined();
  });

  it("makes a product only once it has a name, and folds what it doesn't have into one line", async () => {
    await open(TWO);
    go("/products/new");
    show(<ProductPage />);
    const count = store.list("brand").length;
    await userEvent.type(screen.getByRole("textbox", { name: "Workspace name" }), "Marigold");
    expect(store.list("brand")).toHaveLength(count);
    await userEvent.keyboard("{Enter}");
    await screen.findByText("Nothing made for it yet.");
    expect(store.list("brand")).toHaveLength(count + 1);
    expect(screen.queryByRole("textbox", { name: "Voice" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "a voice" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Voice" }));
  });
});

describe("a product's logo", () => {
  it("reads an address the way people type it", () => {
    expect(["whistle.example", " https://Whistle.example/app ", "http://studio.local:4398", "WHISTLE.example/a?b=1"].map(addressIn)).toEqual([
      "https://whistle.example/", "https://whistle.example/app", "http://studio.local:4398/", "https://whistle.example/a?b=1",
    ]);
    expect(["", "whistle", "not an address", "file:///etc/passwd", "ftp://a.example", "https://"].map(addressIn)).toEqual([null, null, null, null, null, null]);
  });

  it("is a picture he drops, on the kit that is there, and not for films", async () => {
    await open(TWO);
    setOwnIcon(store, "private", new File(["a picture"], "hat.png", { type: "image/png" }));
    await waitFor(() => expect(product("private").kit.data.iconAssetId).toBeDefined());
    const icon = store.get("asset", product("private").kit.data.iconAssetId);
    expect(icon?.data).toMatchObject({ rights: "unknown", rightsNote: expect.stringContaining("Not for films") });
    // No film looks different for it, so there is no new version, though one is made with this kit.
    expect(product("private").versions).toHaveLength(1);
    expect(product("private").kit.data.logoAssetIds).toEqual([]);
  });

  it("can be a file he has, which keeps its note and its place in the library", async () => {
    await open(TWO);
    const files = (rights: string, name: string, more = {}) => ({ sha256: name, name: `${name}.png`, mime: "image/png", bytes: 1, media: "image", rights, origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });
    const text = "the same bytes";
    const sha = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");
    await studio.write({ label: "Files", ops: [{ op: "create", kind: "asset", id: "mine", projectId: null, data: files("unknown", "mine", { sha256: sha, rightsNote: "Ask Dana first." }) }] });
    await waitFor(() => expect(store.get("asset", "mine")).toBeDefined());
    setOwnIcon(store, "alm", new File([text], "mine.png", { type: "image/png" }));
    await waitFor(() => expect(product("alm").kit.data.iconAssetId).toBe("mine"));
    setOwnIcon(store, "wt2", new File(["another"], "only-an-icon.png", { type: "image/png" }));
    await waitFor(() => expect(product("wt").kit.data.iconAssetId).toBeDefined());
    expect(store.get("asset", "mine")?.data.rightsNote).toBe("Ask Dana first.");
    const { result } = renderHook(() => useFiles(NO_FILTER_FILES), { wrapper: ({ children }) => <StoreProvider store={store}>{children}</StoreProvider> });
    expect(result.current.found.map(({ data }) => data.name)).toEqual(["mine.png"]);
  });

  it("is the one he chose last, however late the one before it arrives, on the newest version", async () => {
    await open(TWO);
    const picture = (name: string) => new File([name], `${name}.png`, { type: "image/png" });
    const upload = vi.spyOn(store.api, "upload").mockResolvedValueOnce("late");
    setOwnIcon(store, "wt2", picture("first"));
    // It is in the studio, and not on this device yet.
    await waitFor(() => expect(store.uploads.incoming()[0]?.phase).toBe("arriving"));
    act(() => void openForEdit(store, "wt2", { voice: "Dry" }));
    setOwnIcon(store, "wt2", picture("second"));
    await waitFor(() => expect(product("wt").kit.data.iconAssetId).toBeDefined());
    const chosen = product("wt").kit.data.iconAssetId;
    expect(product("wt").kit.data).toMatchObject({ version: 3, voice: "Dry" });
    const late = { sha256: "late", name: "first.png", mime: "image/png", bytes: 1, media: "image", rights: "unknown", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} };
    await act(async () => void (await studio.write({ label: "Late", ops: [{ op: "create", kind: "asset", id: "late", projectId: null, data: late }] })));
    await waitFor(() => expect(store.get("asset", "late")).toBeDefined());
    await act(() => store.saved());
    expect(upload).toHaveBeenCalledTimes(2);
    expect(product("wt").kit.data.iconAssetId).toBe(chosen);
  });

  it("does not come any more when he sends for one from a website, on the next version of the kit too", async () => {
    await open(TWO);
    vi.spyOn(store.api, "upload").mockImplementation(() => new Promise(() => undefined));
    const isComing = () => store.uploads.incoming().length;
    for (const instead of [() => void sendForIcon(store, product("wt").kit.id, "https://whistle.example/"), () => setOwnIcon(store, product("wt").kit.id, new File(["b"], "b.png", { type: "image/png" }))]) {
      setOwnIcon(store, product("wt").kit.id, new File(["a"], "a.png", { type: "image/png" }));
      expect(isComing()).toBe(1);
      act(() => void store.change("Next version", (tx) => tx.create("brand", { projectId: null, data: kit("Whistle-Stop", { version: product("wt").kit.data.version + 1, productId: "wt" }) })));
      act(instead);
      await waitFor(() => expect(store.uploads.incoming().map(({ name }) => name)).not.toContain("a.png"));
    }
    expect(isComing()).toBe(1);
  });

  it("makes way when he sends for another, and undo brings it back", async () => {
    await open(TWO);
    setOwnIcon(store, "alm", new File(["a picture"], "alm.png", { type: "image/png" }));
    await waitFor(() => expect(product("alm").kit.data.iconAssetId).toBeDefined());
    const own = product("alm").kit.data.iconAssetId;
    await sendForIcon(store, "alm", "https://alm.example/");
    expect(product("alm").kit.data.iconAssetId).toBeUndefined();
    act(() => void store.undo());
    expect(product("alm").kit.data.iconAssetId).toBe(own);
  });

  it("is sent for once the studio knows the product, and he hears why when it finds none", async () => {
    await open(TWO);
    go("/products/new");
    show();
    await userEvent.type(screen.getByRole("textbox", { name: "Workspace name" }), "Marigold");
    await userEvent.type(screen.getByRole("textbox", { name: "Its web address" }), "marigold.example");
    await userEvent.keyboard("{Enter}");
    const job = await waitFor(() => {
      const found = [...studio.entities.values()].find(({ kind }) => kind === "job");
      if (!found) throw new Error("Nobody was sent.");
      return found;
    });
    const { id } = product(store.list("brand").find(({ data }) => data.name === "Marigold")?.id ?? "");
    expect(job.projectId).toBeNull();
    expect(job.data).toMatchObject({ type: "icon", input: { brandId: id, url: "https://marigold.example/" } });
    await screen.findByText("Looking for its logo…");
    await act(async () => void (await studio.write({ label: "Fail", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { status: "failed", error: "There is no icon at marigold.example. Drop a picture here, or paste one." } }] })));
    expect((await screen.findAllByText(/There is no icon at marigold.example/)).length).toBeGreaterThan(0);
    await sendForIcon(store, id, "https://other.example/");
    await screen.findByText("Looking for its logo…");
  });
});

const show = () => render(<StoreProvider store={store}><ProductPage /></StoreProvider>);
