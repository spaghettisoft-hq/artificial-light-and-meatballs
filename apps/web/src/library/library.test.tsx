import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DataOf, type EntityOf, newId } from "../protocol";
import { listenForKeys } from "../shell/commands";
import { go } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { layoutWall, stepFrom, tilesBetween } from "./layout";
import { Exhibit } from "./Exhibit";
import Library from "./Library";
import { moreLike } from "./rights";
import { findAssets, NO_FILTER, type Places } from "./search";
import { usesIn } from "./uses";

const file = (name: string, data: Partial<DataOf<"asset">> = {}, projectId: string | null = null): EntityOf<"asset"> => ({
  id: newId(),
  kind: "asset",
  projectId,
  rev: 1,
  deleted: false,
  updatedAt: "",
  updatedBy: { type: "system", name: "ALM" },
  data: {
    sha256: newId(),
    name,
    mime: "image/png",
    bytes: 1200,
    media: "image",
    rights: "unknown",
    origin: "import",
    silentOnly: false,
    workspace: "studio",
    tags: [],
    derived: {},
    ...data,
  },
});

const PLACES: Places = {
  titleOf: (id) => (id === "film" ? "The Window" : ""),
  usedIn: () => new Set(),
};
const names = (found: readonly EntityOf<"asset">[]) => found.map(({ data }) => data.name);

describe("search", () => {
  const files = [
    file("Nightfall.mp3", { media: "audio", rights: "cleared", rightsNote: "By Scott" }),
    file("Tarmac.mp4", { media: "video" }, "film"),
    file("Night tarmac.png"),
    file("Ledger.pdf", { media: "document", workspace: "private" }, "bank"),
  ];
  const find = (filter: Partial<typeof NO_FILTER>, places = PLACES) => names(findAssets(files, { ...NO_FILTER, ...filter }, places));

  it("needs every word, looks past the name, and puts names first", () => {
    expect(find({ query: "tarmac" })).toEqual(["Tarmac.mp4", "Night tarmac.png"]);
    expect(find({ query: "night tar" })).toEqual(["Night tarmac.png"]);
    expect(find({ query: "scott" })).toEqual(["Nightfall.mp3"]);
    expect(find({ query: "window" })).toEqual(["Tarmac.mp4"]);
    expect(find({ query: "song" })).toEqual([]);
  });

  it("combines plain filters, and counts a shared file a film uses as from that film", () => {
    expect(find({ media: "audio", rights: "cleared" })).toEqual(["Nightfall.mp3"]);
    const shared = files[0]?.id ?? "";
    expect(find({ from: "film" }, { ...PLACES, usedIn: () => new Set([shared]) })).toEqual(["Nightfall.mp3", "Tarmac.mp4"]);
  });

  it("shows a file of the private workspace like any other", () => {
    expect(find({ query: "ledger" })).toEqual(["Ledger.pdf"]);
    expect(find({ from: "bank" })).toEqual(["Ledger.pdf"]);
  });

  it("answers in a frame with 5,000 files", () => {
    const many = Array.from({ length: 5000 }, (_, n) => file(`Section ${n}-${n % 7 === 0 ? "porch" : "runway"}.mp4`));
    // The best of five times the search and not whatever else the machine is doing.
    const times = Array.from({ length: 5 }, () => {
      const began = performance.now();
      expect(findAssets(many, { ...NO_FILTER, query: "porch 14" }, PLACES).length).toBeGreaterThan(0);
      return performance.now() - began;
    });
    expect(Math.min(...times)).toBeLessThan(100);
  });
});

describe("the wall", () => {
  const layout = layoutWall([1.78, 1.78, 0.56, 1, 1.78, 1.78, 1.78], { width: 800, row: 180, gap: 10, caption: 50 });

  it("fills each row to both edges and leaves the last one at its size", () => {
    for (const { from, to } of layout.rows.slice(0, -1)) {
      const last = layout.boxes[to];
      expect(layout.boxes[from]?.x).toBe(0);
      expect((last?.x ?? 0) + (last?.width ?? 0)).toBeCloseTo(800);
    }
    expect(layout.boxes.at(-1)?.height).toBeLessThanOrEqual(180);
  });

  it("finds only what is near the screen, and walks by row", () => {
    const [, second] = layout.rows;
    expect(tilesBetween(layout, 0, 20)).toEqual({ from: 0, to: layout.rows[0]?.to });
    expect(tilesBetween(layout, (second?.y ?? 0) + 1, (second?.y ?? 0) + 2).from).toBe(second?.from);
    expect(layout.boxes[stepFrom(layout, 0, "ArrowDown")]?.row).toBe(1);
    expect(stepFrom(layout, 0, "ArrowUp")).toBe(0);
    expect(tilesBetween(layoutWall([], { width: 800, row: 180, gap: 10, caption: 50 }), 0, 100)).toEqual({ from: 0, to: -1 });
  });
});

it("offers the rest of a batch, apart from its numbers", () => {
  const [one, two, other] = [file("a", { rightsNote: "Frames 0 to 395" }), file("b", { rightsNote: "Frames 396 to 500" }), file("c", { rightsNote: "Bought" })];
  expect(moreLike(new Set([one?.id ?? ""]), [one, two, other].filter((each) => each !== undefined))).toEqual([two?.id]);
});

describe("in the app", () => {
  let studio: FakeStudio;
  let store: Store;
  let stopKeys: () => void;
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

  beforeEach(async () => {
    // jsdom lays nothing out, and the wall asks how wide it is.
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 800 });
    HTMLElement.prototype.showPopover ??= () => undefined;
    HTMLElement.prototype.hidePopover ??= () => undefined;
    studio = new FakeStudio();
    for (const name of ["one.png", "two.png", "three.png"]) studio.addMedia(name, "image/png", "x", { sha256: name, projectId: null });
    store = await Store.open({ database: `library-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
    store.start();
    await waitFor(() => expect(store.list("asset")).toHaveLength(3));
    go("/library");
    stopKeys = listenForKeys();
    render(
      <StoreProvider store={store}>
        <Library />
      </StoreProvider>,
    );
  });

  afterEach(() => {
    stopKeys();
    store.close();
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    go("/");
  });

  const rightsOf = (name: string) => store.list("asset").find(({ data }) => data.name === name)?.data;

  it("marks several at once with a note, in one undoable step, and keeps what a file already said", async () => {
    store.change("Note", (tx) => tx.patch("asset", store.list("asset").find(({ data }) => data.name === "one.png")?.id ?? "", { rightsNote: "From the shoot" }));
    await userEvent.click(await screen.findByRole("checkbox", { name: "Select one.png" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select two.png" }));
    await userEvent.type(screen.getByRole("textbox", { name: "A note for all of them" }), "Percy said yes");
    await userEvent.click(within(screen.getByRole("region", { name: "Selected files" })).getByRole("button", { name: /Cleared/ }));
    expect(rightsOf("one.png")).toMatchObject({ rights: "cleared", rightsNote: "From the shoot\nPercy said yes" });
    expect(rightsOf("two.png")).toMatchObject({ rights: "cleared", rightsNote: "Percy said yes" });
    expect(rightsOf("three.png")?.rights).toBe("unknown");
    act(() => void store.undo());
    expect(rightsOf("two.png")?.rights).toBe("unknown");
    expect(rightsOf("two.png")?.rightsNote).toBeUndefined();
  });

  it("opens with Space, steps with an arrow, answers with a number and closes with Space", async () => {
    const [first, second] = await screen.findAllByRole("button", { name: /^Open / });
    const nameOf = (button: HTMLElement | undefined) => button?.getAttribute("aria-label")?.replace("Open ", "") ?? "";
    const next = nameOf(second);
    first?.focus();
    fireEvent.keyDown(first as HTMLElement, { key: " " });
    expect(await screen.findByRole("textbox", { name: "File name" })).toHaveProperty("value", nameOf(first));
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(await screen.findByDisplayValue(next)).toBeDefined();
    fireEvent.keyDown(document.body, { key: "4" });
    expect(rightsOf(next)?.rights).toBe("blocked");
    fireEvent.keyDown(document.body, { key: " " });
    expect(screen.queryByRole("textbox", { name: "File name" })).toBeNull();
  });

  it("knows every place a file is used", () => {
    const id = store.list("asset")[0]?.id ?? "";
    act(() => {
      store.change("Cast", (tx) => {
        const data = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [id], likeness: "fictional" as const };
        tx.create("character", { id: "gail", projectId: null, data });
      });
    });
    expect(usesIn(store).of(id)).toMatchObject([{ where: "Gail", what: "Cast", href: "/cast/gail" }]);
  });
});

it("never plays the sound of a silent-only clip, even from this device's own copy", async () => {
  const studio = new FakeStudio();
  const store = await Store.open({ database: `exhibit-${newId()}`, api: new Api(studio.fetch) });
  const loud = file("Demo.mp4", { media: "video", mime: "video/mp4" });
  const personal = file("At home.mp4", { media: "video", mime: "video/mp4", silentOnly: true });
  // It was added a moment ago, and the studio has not taken the sound out yet.
  store.uploads.localPicture = (id) => (id === personal.id ? "blob:the-original" : undefined);
  const at = (asset: EntityOf<"asset">) => (
    <StoreProvider store={store}>
      <Exhibit asset={asset} />
    </StoreProvider>
  );
  const page = render(at(loud));
  await userEvent.click(screen.getByRole("button", { name: "Turn the sound on" }));
  expect(screen.getByLabelText<HTMLVideoElement>("Demo.mp4").muted).toBe(false);
  page.rerender(at(personal));
  const video = screen.getByLabelText<HTMLVideoElement>("At home.mp4");
  expect(video.src).toBe("blob:the-original");
  expect(video.muted).toBe(true);
  store.close();
});
