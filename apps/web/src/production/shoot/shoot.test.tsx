import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { needsOf } from "../../home/needs";
import type { DataOf, EditableKind, QuoteRequest } from "../../protocol";
import { listenForKeys } from "../../shell/commands";
import { go, here, projectHref } from "../../shell/router";
import { type Store, StoreProvider } from "../../store";
import { openFilm, PROJECT } from "../../test/film";
import type { FakeStudio } from "../../test/studio";
import { FilmPlayer } from "../../player";
import { bookingFor } from "../booking";
import ProductionRoom from "../ProductionRoom";
import { planSentence } from "./plan";

let open: { store: Store; studio: FakeStudio };
afterEach(() => open.store.close());

const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: {}, referenceAssetIds: [] };
const shot = (sceneId: string, beatId: string): DataOf<"shot"> => ({ sceneId, order: "a0", beatIds: [beatId], title: sceneId, camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>): Promise<void> {
  await open.studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId: PROJECT, data }] });
  await vi.waitFor(() => expect(open.store.get(kind, id)).toBeTruthy());
}
const job = (id: string, data: Pick<DataOf<"job">, "type" | "input"> & Partial<DataOf<"job">>) => add("job", id, { status: "succeeded", attempt: 1, ...data });

/** Three scenes, each with a line and a shot. */
async function film(status: "open" | "approved" = "approved"): Promise<Store> {
  const names = ["pot", "lid", "spoon"];
  open = await openFilm(names.map((id) => ({ id, status, beats: [{ id: `${id}-line`, speaker: "Karen", line: `The ${id}.` }] })));
  for (const id of names) await add("shot", `${id}-shot`, shot(id, `${id}-line`));
  return open.store;
}

function show(): void {
  go(projectHref(PROJECT, {}, "produce"));
  render(
    <StoreProvider store={open.store}>
      <ProductionRoom projectId={PROJECT} />
    </StoreProvider>,
  );
}

it("opens with the whole film as one sentence, one number and one press, and buys exactly that", async () => {
  const store = await film();
  const asked: QuoteRequest[] = [];
  vi.spyOn(store.api, "createJob").mockImplementation(async ({ id, type, input }) => {
    if (type === "produce") await job(id, { type, input: { ...input }, result: { takes: [{ shotId: "lid-shot", takes: 2, why: "the look" }] } });
    return [];
  });
  vi.spyOn(store.api, "quote").mockImplementation(async (quote) => {
    asked.push(quote);
    await job(quote.id, { type: "quote", input: { items: quote.items }, result: { centicredits: quote.items.map(() => 2_000), balanceCenticredits: 125_050 } });
    return [];
  });
  const want = vi.spyOn(store.api, "askApproval").mockResolvedValue([]);
  const decide = vi.spyOn(store.api, "decideApproval").mockResolvedValue([]);
  show();
  const opening = await screen.findByRole("region", { name: "The shoot" });
  await within(opening).findByRole("heading", { name: "3 shots, two takes for the one that matters most" });
  await within(opening).findByText("80 credits");
  expect(within(opening).getByText("You have 1,250")).toBeDefined();
  // The whole film first, and then the second takes.
  expect(asked.at(-1)?.items.map((item) => "shotId" in item && item.shotId)).toEqual(["pot-shot", "lid-shot", "spoon-shot", "lid-shot"]);
  await userEvent.click(within(opening).getByRole("button", { name: "Shoot the film" }));
  await waitFor(() => expect(decide).toHaveBeenCalledWith(expect.any(String), { decision: "approved", capCenticredits: 8_000 }));
  expect(want).toHaveBeenCalledWith(expect.objectContaining({ capCenticredits: 8_000 }));
});

it("doesn't offer what he can't pay, and is not in the way before every scene is Ready", async () => {
  const store = await film();
  vi.spyOn(store.api, "createJob").mockRejectedValue(new Error("Nobody there."));
  vi.spyOn(store.api, "quote").mockImplementation(async (quote) => {
    await job(quote.id, { type: "quote", input: { items: quote.items }, result: { centicredits: quote.items.map(() => 2_000), balanceCenticredits: 5_000 } });
    return [];
  });
  show();
  // Nobody planned it, so ALM goes by its own rule: the last line on camera gets two.
  await screen.findByText("You have 50 at Higgsfield, so this doesn’t fit.");
  expect(screen.getByRole("heading", { name: planSentence(3, 1) })).toBeDefined();
  expect(screen.getByRole("button", { name: "Shoot the film" })).toHaveProperty("disabled", true);
  await userEvent.click(screen.getByRole("button", { name: "Change something first" }));
  expect(await screen.findByRole("button", { name: "Back to the whole film" })).toBeDefined();
  store.change("Revise", (tx) => tx.patch("scene", "pot", { status: "revise" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Back to the whole film" })).toBeNull());
});

it("says how far it is, then that the cut is ready, and which shots need him", async () => {
  const store = await film();
  await add("approval", "yes", { provider: "higgsfield", shotIds: ["pot-shot", "lid-shot"], capCenticredits: 100, basis: "", status: "approved", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 100, reason: "" });
  await job("z1", { type: "produce", input: { approvalId: "yes", quoteId: "quote" }, status: "running", progress: { message: "2 of 4 takes are here" } });
  for (const shotId of ["pot-shot", "lid-shot"]) await job(`paid-${shotId}`, { type: "generate", input: { quoteId: "quote", shotId, recipe } });
  show();
  expect(await screen.findByText("2 of 4 takes are here")).toBeDefined();
  await add("take", "t1", { shotId: "pot-shot", number: 1, recipe, status: "failed", reason: "The filter refused it." });
  await add("take", "t2", { shotId: "lid-shot", number: 1, assetId: "clip", recipe, status: "ready", critic: { why: "Her hand has six fingers.", isWrong: true } });
  await add("cut", "cut", { name: "Cut 1", number: 1, status: "draft", sections: [], basis: {}, format: { width: 1920, height: 1080, fps: 24 }, mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 } });
  expect(screen.queryByText(/come out right/)).toBeNull();
  const now = open.studio.entities.get("z1");
  await open.studio.write({ label: "Done", ops: [{ op: "patch", id: "z1", baseRev: now?.rev ?? 1, patch: { status: "succeeded", progress: null, result: { cutId: "cut" } } }] });
  const watch = await screen.findByRole("button", { name: "Watch it" });
  const odd = screen.getByRole("region", { name: "Shots that need you" });
  expect(within(odd).getByRole("heading").textContent).toBe("Two shots didn’t come out right");
  expect(needsOf(store).map(({ text }) => text)).toEqual(["Watch your first cut", "Two shots didn’t come out right"]);
  await userEvent.click(within(odd).getByRole("button", { name: /six fingers/ }));
  expect(here()).toMatchObject({ at: { shot: "lid-shot" } });
  const play = vi.spyOn(FilmPlayer.prototype, "play").mockReturnValue(undefined);
  await userEvent.click(watch);
  expect(here()).toMatchObject({ room: "edit", at: { view: "review", cut: "cut", f: 0 } });
  await waitFor(() => expect(play).toHaveBeenCalled());
});

it("shows the whole film and its price again after he looked at single shots", async () => {
  const store = await film();
  vi.spyOn(store.api, "createJob").mockRejectedValue(new Error("Nobody there."));
  vi.spyOn(store.api, "quote").mockImplementation(async (quote) => {
    await job(quote.id, { type: "quote", input: { items: quote.items }, result: { centicredits: quote.items.map(() => 2_000), balanceCenticredits: 100_000 } });
    return [];
  });
  show();
  expect(await screen.findByText("80 credits")).toBeDefined();
  await userEvent.click(screen.getByRole("button", { name: "Change something first" }));
  const [first] = await screen.findAllByRole("checkbox");
  expect(first).toHaveProperty("checked", false);
  if (first) await userEvent.click(first);
  await userEvent.click(screen.getByRole("button", { name: "Back to the whole film" }));
  expect(await screen.findByText("80 credits")).toBeDefined();
  expect(screen.getByRole("heading", { name: planSentence(3, 1) })).toBeDefined();
});

it("never sells one shot as the whole film while the plan is still being made", async () => {
  const store = await film();
  vi.spyOn(store.api, "createJob").mockResolvedValue([]);
  vi.spyOn(store.api, "quote").mockImplementation(async (quote) => {
    await job(quote.id, { type: "quote", input: { items: quote.items }, result: { centicredits: quote.items.map(() => 2_000), balanceCenticredits: 100_000 } });
    return [];
  });
  // The price of one shot, from before everything was Ready.
  const booking = bookingFor(store, PROJECT);
  booking.choose(["pot-shot"]);
  await booking.price();
  show();
  await screen.findByRole("heading", { name: "Going through the shots" });
  expect(screen.queryByText("20 credits")).toBeNull();
  expect(screen.getByRole("button", { name: "Shoot the film" })).toHaveProperty("disabled", true);
  expect(booking.get().chosen.size).toBe(0);
});

it("stays with the shots when he closes one, and says how far the film is while one more take is done", async () => {
  const store = await film();
  vi.spyOn(store.api, "createJob").mockRejectedValue(new Error("Nobody there."));
  vi.spyOn(store.api, "quote").mockResolvedValue([]);
  show();
  await userEvent.click(await screen.findByRole("button", { name: "Change something first" }));
  await userEvent.click(await screen.findByRole("button", { name: /1A/, expanded: false }));
  await userEvent.click(await screen.findByRole("button", { name: /1A/, expanded: true }));
  expect(screen.getByRole("button", { name: "Back to the whole film" })).toBeDefined();
  await job("z1", { type: "produce", input: { approvalId: "all", quoteId: "all" }, status: "running", progress: { message: "2 of 4 takes are here" } });
  await job("z2", { type: "produce", input: { approvalId: "all", quoteId: "one" } });
  expect(await screen.findByText("2 of 4 takes are here")).toBeDefined();
});

it("speaks of the first cut only until there is a newer one", async () => {
  const store = await film();
  const cut = (number: number): DataOf<"cut"> => ({ name: `Cut ${number}`, number, status: number === 1 ? "draft" : "ready", sections: [], basis: {}, format: { width: 1920, height: 1080, fps: 24 }, mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 } });
  await job("z1", { type: "produce", input: { approvalId: "yes", quoteId: "quote" }, result: { cutId: "cut1" } });
  await add("cut", "cut1", cut(1));
  expect(needsOf(store).map(({ text }) => text)).toEqual(["Watch your first cut"]);
  await add("cut", "cut2", cut(2));
  expect(needsOf(store).map(({ text }) => text)).toEqual(["Watch Cut 2"]);
});

it("turns down the clip that plays with X, and never the drawing he called Ready", async () => {
  const store = await film();
  const stop = listenForKeys();
  for (const [id, media] of [["drawing", "image"], ["clip", "video"]] as const) await add("asset", id, { sha256: id, name: id, mime: media === "video" ? "video/mp4" : "image/png", bytes: 1, media, rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {}, frames: 48, fps: 24 });
  await add("take", "drawn", { shotId: "pot-shot", number: 1, assetId: "drawing", recipe: { ...recipe, provider: "codex" }, status: "ready" });
  store.change("Ready", (tx) => tx.patch("shot", "pot-shot", { pickedTakeId: "drawn" }));
  await add("take", "shot", { shotId: "pot-shot", number: 2, assetId: "clip", recipe, status: "ready" });
  go(projectHref(PROJECT, { shot: "pot-shot" }, "produce"));
  render(
    <StoreProvider store={store}>
      <ProductionRoom projectId={PROJECT} />
    </StoreProvider>,
  );
  await screen.findByRole("button", { name: "Use take 2" });
  await userEvent.keyboard("x");
  expect(store.list("take").filter(({ data }) => data.status === "rejected").map(({ id }) => id)).toEqual(["shot"]);
  stop();
});

it("chooses nothing any more once the film is being shot, on a page that heard of it late", async () => {
  const store = await film();
  vi.spyOn(store.api, "createJob").mockRejectedValue(new Error("Nobody there."));
  vi.spyOn(store.api, "quote").mockResolvedValue([]);
  show();
  await screen.findByRole("heading", { name: planSentence(3, 1) });
  await job("z1", { type: "produce", input: { approvalId: "yes", quoteId: "quote" }, status: "running", progress: { message: "2 of 4 takes are here" } });
  expect(await screen.findByText("2 of 4 takes are here")).toBeDefined();
  expect(screen.getAllByRole("checkbox").filter((box) => (box as HTMLInputElement).checked)).toEqual([]);
});
