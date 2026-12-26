// What goes out for a shot is on the screen before anybody presses Shoot, and it is what goes out.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataOf, EditableKind, QuoteRequest } from "../protocol";
import { go, projectHref, type Spot } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { ApproveDialog } from "./ApproveDialog";
import { Booking } from "./booking";
import ProductionRoom from "./ProductionRoom";
import { filesToSend, isRecipeOfNow, outboundOf, recipeFor, recipeNow } from "./recipe";
import { SentFiles } from "./SentFiles";

let store: Store;
let studio: FakeStudio;

async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const asset = (name: string, media: "image" | "video"): DataOf<"asset"> => ({ sha256: name, name, mime: media === "video" ? "video/mp4" : "image/png", bytes: 1, media, rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: { proxy: name, poster: `${name}-poster` }, ...(media === "video" && { frames: 48, fps: 24 }) });
const shot = () => store.get("shot", "lid") ?? expect.fail("No shot.");

beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  ({ store, studio } = await openFilm([{ id: "kitchen", status: "approved", frameAssetId: "still", beats: [{ id: "b1", speaker: "Karen", line: "Is that my pot?" }] }]));
  await add("asset", "still", asset("board.png", "image"));
  await add("asset", "walk", asset("walk.mp4", "video"));
  await add("asset", "turn", asset("turn.mp4", "video"));
  await add("asset", "face", asset("karen.png", "image"), null);
  await add("character", "karen", { name: "Karen", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["face"], likeness: "fictional" }, null);
  await add("shot", "lid", { sceneId: "kitchen", order: "a0", beatIds: ["b1"], title: "The lid", camera: "Close", prompt: "", characterIds: ["karen"], params: {}, frames: 48, videoReferenceAssetIds: ["turn", "walk", "face"] });
});
afterEach(() => {
  cleanup();
  store.close();
  go("/");
  vi.restoreAllMocks();
});

function show(spot: Spot = {}): void {
  go(projectHref(PROJECT, spot, "produce"));
  render(<StoreProvider store={store}><ProductionRoom projectId={PROJECT} /></StoreProvider>);
}
const filesIn = (element: HTMLElement) => within(within(element).getByRole("list", { name: "Files that go with it" })).getAllByRole("listitem");
const SENT = ["Start frame board.png", "Reference image karen.png", "Video reference turn.mp4", "Video reference walk.mp4"];
const prices = (asked: QuoteRequest[] = []) => {
  vi.spyOn(store.api, "createJob").mockRejectedValue(new Error("Nobody there."));
  vi.spyOn(store.api, "quote").mockImplementation(async (quote) => {
    asked.push(quote);
    await add("job", quote.id, { type: "quote", input: { items: quote.items }, status: "succeeded", attempt: 1, result: { centicredits: quote.items.map(() => 1875) } });
    return [];
  });
  return asked;
};

describe("Produce", () => {
  it("shows each shot of the whole film with its still, its very prompt, who makes it and every file, and that is what is priced", async () => {
    const asked = prices();
    show();
    const card = within(await screen.findByRole("region", { name: "What goes out" })).getByRole("listitem", { name: "1A" });
    // Before there is a price.
    expect(filesIn(card).map((one) => one.textContent)).toEqual(SENT);
    expect(filesIn(card).every((one) => one.querySelector("img"))).toBe(true);
    expect(card.querySelector(".shoot-still img")).not.toBeNull();
    expect(within(card).getByText("Kling 4.0 Flash")).toBeTruthy();
    await screen.findByText("18.75 credits");
    // The yes is one press away, so who gets it is beside how much.
    expect(within(screen.getByRole("region", { name: "The shoot" })).getByText("to Higgsfield")).toBeTruthy();
    const [item] = asked.at(-1)?.items ?? [];
    expect(item?.recipe.referenceAssetIds).toEqual(["still", "face", "turn", "walk"]);
    expect(card.querySelector(".shoot-prompt")?.textContent).toBe(item?.recipe.prompt);
    expect(item?.recipe.prompt).toContain("Is that my pot?");
    expect(filesIn(card).map((one) => one.textContent)).toEqual(SENT);
  });

  it("shows the same beside the prompt of a shot that is open, and says which clip its model has no use for", async () => {
    show({ shot: "lid" });
    const row = await waitFor(() => document.querySelector<HTMLElement>("[data-shot=lid]") ?? expect.fail("No row."));
    expect(filesIn(row).map((one) => one.textContent)).toEqual(SENT);
    act(() => void store.change("Another model", (tx) => tx.patch("shot", "lid", { model: "veo3_1" })));
    await waitFor(() => expect(filesIn(row).map((one) => one.textContent)).toEqual(["Start frame board.png"]));
    expect(within(row).getByText(/^Not sent, because .* can’t use it here: turn\.mp4, walk\.mp4\.$/)).toBeTruthy();
    // Nothing is chosen, so nothing was asked for either.
    expect(studio.requests.filter((one) => one.includes("quotes"))).toEqual([]);
  });

  it("names both pictures of a camera move before they are cut", async () => {
    store.change("Move", (tx) => tx.patch("beat", "b1", { move: { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 } } }));
    store.change("Without clips", (tx) => tx.patch("shot", "lid", { videoReferenceAssetIds: null }));
    expect(filesToSend(store, shot())).toEqual(["board.png as the camera starts", "board.png as the camera ends"]);
  });

  it("offers a private film nobody who is outside, and says why", async () => {
    store.change("Keep it here", (tx) => tx.patch("project", PROJECT, { workspace: "private" }));
    show({ shot: "lid" });
    await userEvent.click(await screen.findByRole("button", { name: /Kling 4\.0 Flash/ }));
    expect(screen.getByText(/^Private films stay on this computer, so they can’t use an outside provider\./)).toBeTruthy();
    expect(screen.queryAllByRole("radio", { hidden: true })).toEqual([]);
    expect(screen.queryByRole("searchbox", { name: "Search every model", hidden: true })).toBeNull();
  });

  it("offers what other providers have by name, after the ones that earned their place, and films a shot with it", async () => {
    show({ shot: "lid" });
    await userEvent.click(await screen.findByRole("button", { name: /Kling 4\.0 Flash/ }));
    const moving = () => within(screen.getByRole("radiogroup", { name: "Moving", hidden: true })).getAllByRole("radio", { hidden: true }).map((one) => one.querySelector("strong")?.textContent);
    expect(moving()[0]).toBe("Kling 4.0 Flash");
    expect(moving().indexOf("Kling v4 at fal.ai")).toBeGreaterThan(moving().indexOf("Kling 4.0"));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search every model", hidden: true }), { target: { value: "fal.ai" } });
    expect(moving()).toEqual(["Kling v4 at fal.ai"]);
    await userEvent.click(screen.getByRole("radio", { name: /Kling v4 at fal\.ai/, hidden: true }));
    expect(shot().data.model).toBe("kling/v4/image-to-video");
    expect(await recipeFor(store, shot())).toMatchObject({ provider: "fal", referenceAssetIds: ["still"], params: { roles: { still: "start_image_url" } } });
  });
});

it("has each file with what it is for in the question about the money", async () => {
  prices();
  const booking = new Booking(store, PROJECT);
  render(<StoreProvider store={store}><ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} /></StoreProvider>);
  act(() => void booking.showPrice(["lid"]));
  const sent = await screen.findByRole("region", { name: "Exactly what is sent" });
  expect(filesIn(sent).map((one) => one.textContent)).toEqual(SENT);
});

it("takes clips in another order for another request", async () => {
  const recipe = await recipeFor(store, shot());
  expect(isRecipeOfNow(store, shot(), recipe)).toBe(true);
  store.change("Turn them round", (tx) => tx.patch("shot", "lid", { videoReferenceAssetIds: ["walk", "turn"] }));
  expect(isRecipeOfNow(store, shot(), recipe)).toBe(false);
});

it("takes pictures in another order for another request too, but not the ones a camera move is cut into", async () => {
  const recipe = await recipeFor(store, shot());
  const turned = (ids: string[]) => ({ ...recipe, referenceAssetIds: ids });
  expect(recipe.referenceAssetIds).toEqual(["still", "face", "turn", "walk"]);
  expect(isRecipeOfNow(store, shot(), turned(["still", "face", "turn", "walk"]))).toBe(true);
  expect(isRecipeOfNow(store, shot(), turned(["face", "still", "turn", "walk"]))).toBe(false);

  // Two pictures for the same use.
  await add("asset", "other", asset("gail.png", "image"), null);
  await add("character", "gail", { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["other"], likeness: "fictional" }, null);
  store.change("Two of them", (tx) => tx.patch("shot", "lid", { characterIds: ["karen", "gail"], videoReferenceAssetIds: null }));
  const both = await recipeFor(store, shot());
  const [start, ...faces] = both.referenceAssetIds;
  expect(faces.toSorted()).toEqual(["face", "other"]);
  expect(isRecipeOfNow(store, shot(), both)).toBe(true);
  expect(isRecipeOfNow(store, shot(), { ...both, referenceAssetIds: [start!, ...faces.toReversed()] })).toBe(false);

  store.change("Move", (tx) => tx.patch("beat", "b1", { move: { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 } } }));
  const moving = recipeNow(store, shot());
  const { still: starts, end: ends, ...rest } = moving.params.roles as Record<string, string>;
  const cut = { ...moving, params: { ...moving.params, roles: { ...rest, first: starts, last: ends } }, referenceAssetIds: moving.referenceAssetIds.map((id) => ({ still: "first", end: "last" })[id] ?? id) };
  expect(cut.referenceAssetIds).toEqual(expect.arrayContaining(["first", "last"]));
  expect(isRecipeOfNow(store, shot(), cut)).toBe(true);
  expect(isRecipeOfNow(store, shot(), { ...cut, referenceAssetIds: cut.referenceAssetIds.toReversed() })).toBe(false);
});

it("lists a file that is there twice, and calls one nobody knows a file", () => {
  const complaints = vi.spyOn(console, "error");
  const files = outboundOf(store, { referenceAssetIds: ["walk", "gone", "walk"], params: { roles: { walk: "video_references", gone: "video_references" } } });
  render(<SentFiles files={files} />);
  expect(screen.getAllByRole("listitem").map((one) => one.textContent)).toEqual(["Video reference walk.mp4", "Video reference a file", "Video reference walk.mp4"]);
  expect(complaints).not.toHaveBeenCalled();
});
