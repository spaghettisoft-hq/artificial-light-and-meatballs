import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { DataOf, EditableKind } from "../protocol";
import { listenForKeys } from "../shell/commands";
import { go, here, projectHref, type Spot } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import ProductionRoom from "./ProductionRoom";
import Queue from "./queue/Queue";

let open: { store: Store; studio: FakeStudio };
let stop: () => void;
afterEach(() => {
  stop();
  open.store.close();
});

async function film(): Promise<Store> {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  open = await openFilm([{ id: "kitchen", beats: [{ id: "b1", line: "Is that my pot?" }] }]);
  stop = listenForKeys();
  return open.store;
}

async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>): Promise<void> {
  await open.studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId: PROJECT, data }] });
  await vi.waitFor(() => expect(open.store.get(kind, id)).toBeTruthy());
}

function show(spot: Spot = {}): void {
  go(projectHref(PROJECT, spot, "produce"));
  render(
    <StoreProvider store={open.store}>
      <ProductionRoom projectId={PROJECT} />
    </StoreProvider>,
  );
}

const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: {}, referenceAssetIds: [] };
const SHOT: DataOf<"shot"> = { sceneId: "kitchen", order: "a0", beatIds: ["b1"], title: "The lid", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 };
const video = (id: string): DataOf<"asset"> => ({ sha256: id, name: id, mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {}, frames: 48, fps: 24 });
const request = (capCenticredits: number, more: Partial<DataOf<"approval">> = {}): DataOf<"approval"> => ({
  provider: "higgsfield", shotIds: [], beatIds: ["b1"], capCenticredits, basis: "", status: "requested", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "For the read", ...more,
});

it("turns down the take he points at, however many came after it", async () => {
  const store = await film();
  await add("shot", "shot", SHOT);
  for (let number = 1; number <= 6; number++) {
    await add("asset", `file${number}`, video(`file${number}`));
    await add("take", `t${number}`, { shotId: "shot", number, assetId: `file${number}`, recipe, status: "ready" });
  }
  show({ shot: "shot" });
  await userEvent.hover(await screen.findByRole("button", { name: "Use take 1" }));
  await userEvent.keyboard("x");
  const down = store.list("take").filter(({ data }) => data.status === "rejected");
  expect(down.map(({ id }) => id)).toEqual(["t1"]);
});

it("won't let him approve a request while an earlier try may have been charged, and says which", async () => {
  const store = await film();
  const paid = { provider: "higgsfield", model: "kling4_0", quoteCenticredits: 1875, reservedCenticredits: 1875 };
  const decide = vi.spyOn(store.api, "decideApproval").mockResolvedValue([]);
  await add("shot", "shot", SHOT);
  await add("job", "lost", { type: "generate", input: { shotId: "shot" }, status: "failed", attempt: 1, paid: { ...paid, state: "unknown" } });
  await add("take", "t1", { shotId: "shot", number: 1, jobId: "lost", recipe, status: "waiting" });
  await add("approval", "one", request(900, { shotIds: ["shot"], beatIds: [] }));
  show({ open: "request-one" });
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Nobody knows yet whether the last take of 1A was charged.");
  expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Approve 9 credits" }).disabled).toBe(true);
  // Once he says, the same dialog goes on.
  await open.studio.write({ label: "Settle", ops: [{ op: "patch", id: "lost", baseRev: 1, patch: { paid: { ...paid, state: "failed" } } }] });
  await userEvent.click(await within(dialog).findByRole("button", { name: "Approve 9 credits" }));
  await waitFor(() => expect(decide).toHaveBeenCalledWith("one", { decision: "approved" }));
});

it("opens the request he pressed, and the others stay", async () => {
  await film();
  await add("shot", "shot", SHOT);
  await add("approval", "one", request(500));
  await add("approval", "two", request(900));
  show({ open: "request-two" });
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("button", { name: "Approve 9 credits" })).toBeDefined();
  await waitFor(() => expect(here()).toMatchObject({ at: {} }));
});

it("shows a request for voices in a film that has no shots yet", async () => {
  await film();
  await add("approval", "one", request(500));
  show();
  await userEvent.click(await screen.findByRole("button", { name: "See the request" }));
  expect(await screen.findByRole("button", { name: "Approve 5 credits" })).toBeDefined();
});

it("keeps asking about a picked take in the Queue, and settles at what the provider's history says", async () => {
  const store = await film();
  await add("shot", "shot", { ...SHOT, pickedTakeId: "t1" });
  await add("asset", "kept", video("kept"));
  const paid = { provider: "higgsfield", model: "kling4_0", quoteCenticredits: 1875, reservedCenticredits: 1875, state: "unknown" as const };
  await add("job", "lost", { type: "generate", input: { shotId: "shot" }, attempt: 1, status: "failed", error: "The reply was lost.", paid });
  await add("take", "t1", { shotId: "shot", number: 1, jobId: "lost", assetId: "kept", recipe, status: "picked" });
  const settle = vi.spyOn(store.api, "settleJob").mockResolvedValue([]);
  render(
    <StoreProvider store={store}>
      <Queue />
    </StoreProvider>,
  );
  const needs = await screen.findByRole("region", { name: "Needs you" });
  expect(within(needs).getByRole("link", { name: /The lid/ }).getAttribute("href")).toBe(`/p/${PROJECT}/produce?shot=shot`);
  // Its row is there once, not under Done as well.
  expect(screen.getAllByText("The lid")).toHaveLength(1);
  const charged = within(needs).getByRole("spinbutton", { name: "Credits it charged" });
  await userEvent.clear(charged);
  await userEvent.type(charged, "22.55");
  await userEvent.click(within(needs).getByRole("button", { name: "It charged that" }));
  expect(settle).toHaveBeenCalledWith("lost", 2255);
});

it("leads from every row of the Queue to Produce", async () => {
  const store = await film();
  await add("shot", "shot", SHOT);
  await add("approval", "one", request(500, { shotIds: ["shot"] }));
  await add("job", "line", { type: "generate", input: { beatId: "b1", line: "Is that my pot?" }, attempt: 1, status: "running" });
  await add("job", "shooting", { type: "generate", input: { shotId: "shot" }, attempt: 1, status: "running" });
  await add("take", "t1", { shotId: "shot", number: 1, jobId: "shooting", recipe, status: "waiting" });
  render(<StoreProvider store={store}><Queue /></StoreProvider>);
  await screen.findByRole("region", { name: "Running" });
  expect(screen.getAllByRole("link").map((row) => row.getAttribute("href"))).toEqual([
    `/p/${PROJECT}/produce?shot=shot&open=request-one`,
    `/p/${PROJECT}/produce?scene=kitchen`,
    `/p/${PROJECT}/produce?shot=shot`,
  ]);
});

it("starts from the next one's price when he settles the first of two", async () => {
  const store = await film();
  await add("shot", "shot", SHOT);
  for (const [number, quoteCenticredits] of [[1, 500], [2, 900]] as const) {
    const paid = { provider: "higgsfield", model: "kling4_0", quoteCenticredits, reservedCenticredits: quoteCenticredits, state: "unknown" as const };
    await add("job", `lost${number}`, { type: "generate", input: { shotId: "shot" }, attempt: 1, status: "failed", paid });
    await add("take", `t${number}`, { shotId: "shot", number, jobId: `lost${number}`, recipe, status: "waiting" });
  }
  show();
  const charged = async () => (await screen.findByRole<HTMLInputElement>("spinbutton", { name: "Credits it charged" })).value;
  expect(await charged()).toBe("5");
  const job = store.get("job", "lost1") ?? expect.fail("No job.");
  await open.studio.write({ label: "Settled", ops: [{ op: "patch", id: "lost1", baseRev: job.rev, patch: { paid: { ...job.data.paid, state: "failed", chargedCenticredits: 0 } } }] });
  await waitFor(async () => expect(await charged()).toBe("9"));
});

it("does the same for two recordings of one line", async () => {
  const store = await film();
  await add("shot", "shot", SHOT);
  for (const [id, quoteCenticredits] of [["said1", 100], ["said2", 300]] as const) {
    const paid = { provider: "higgsfield", model: "text2speech_v2", quoteCenticredits, reservedCenticredits: quoteCenticredits, state: "unknown" as const };
    await add("job", id, { type: "generate", input: { beatId: "b1" }, attempt: 1, status: "failed", paid });
  }
  show({ shot: "shot" });
  const charged = async () => (await screen.findByRole<HTMLInputElement>("spinbutton", { name: "Credits it charged" })).value;
  const first = await charged();
  const [id, next] = first === "1" ? ["said1", "3"] : ["said2", "1"];
  const job = store.get("job", id) ?? expect.fail("No job.");
  await open.studio.write({ label: "Settled", ops: [{ op: "patch", id, baseRev: job.rev, patch: { paid: { ...job.data.paid, state: "failed", chargedCenticredits: 0 } } }] });
  await waitFor(async () => expect(await charged()).toBe(next));
});

it("has the voice over the last card to record, and no card to shoot", async () => {
  await film();
  await add("shot", "shot", SHOT);
  await add("scene", "end", { order: "b", title: "End", status: "open", action: "White words on black.", sound: "" });
  const beat = { sceneId: "end", action: "", advance: { type: "auto" as const }, gapFrames: 0, alternates: [] };
  await add("beat", "name", { ...beat, order: "a0", speaker: "On screen", line: "Al Dente" });
  await add("beat", "said", { ...beat, order: "a1", speaker: "Sloane", line: "Call somebody you like." });
  await add("shot", "card", { ...SHOT, sceneId: "end", beatIds: ["name", "said"], title: "" });
  show();
  const lines = await screen.findByRole("list", { name: "Lines over the cards" });
  expect(within(lines).getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual(["Sloane Call somebody you like.Record"]);
  expect(document.querySelectorAll("[data-shot]")).toHaveLength(1);
});

it("warns on the shot prompt when the outgoing video prompt passes 1,800 characters", async () => {
  await film();
  await add("shot", "shot", { ...SHOT, prompt: "A long quiet hallway. ".repeat(100) });
  show({ shot: "shot" });
  const warning = await screen.findByRole("status");
  expect(warning.textContent).toContain("Long prompt");
  expect(warning.textContent).toContain("1,800");
});

it("does not mark take 2 outdated after bringing back a rejected take 1", async () => {
  const store = await film();
  await add("shot", "shot", { ...SHOT, prompt: "Rain on brick." });
  await add("asset", "clip1", video("clip1"));
  await add("asset", "clip2", video("clip2"));
  await add("take", "t1", { shotId: "shot", number: 1, assetId: "clip1", recipe: { ...recipe, prompt: "Rain on brick." }, status: "rejected", reason: "Six fingers" });
  await add("take", "t2", { shotId: "shot", number: 2, assetId: "clip2", recipe: { ...recipe, prompt: "Rain on brick.\n\nAvoid this: Six fingers.\n\nNo background music or score. No subtitles or on-screen text." }, status: "picked" });
  store.change("Pick take 2", (tx) => tx.patch("shot", "shot", { pickedTakeId: "t2" }));
  show({ shot: "shot" });
  await userEvent.click((await screen.findAllByRole("button", { name: "Bring back take 1" }))[0]!);
  await waitFor(() => expect(store.get("take", "t1")?.data.status).toBe("ready"));
  expect(screen.queryByText(/was made before you changed this shot/)).toBeNull();
});
