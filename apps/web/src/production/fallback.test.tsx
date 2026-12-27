// What a shot offers once a provider's filter turned it down, and what the critic offers for a take. Nothing here may buy anything by itself.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataOf, EditableKind, QuoteRequest } from "../protocol";
import { go, projectHref } from "../shell/router";
import { RequestError, type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { bookingFor } from "./booking";
import { alternateFor } from "./fallback";
import ProductionRoom from "./ProductionRoom";
import { recipeNow } from "./recipe";

let store: Store;
let studio: FakeStudio;
const HASH = "3fa9".repeat(16);

async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const asset = (name: string, media: "image" | "video"): DataOf<"asset"> => ({ sha256: name, name, mime: media === "video" ? "video/mp4" : "image/png", bytes: 1, media, rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { proxy: name, poster: `${name}-poster` }, ...(media === "video" && { frames: 48, fps: 24 }) });
const shot = () => store.get("shot", "lid") ?? expect.fail("No shot.");
const recipe = (more = {}) => ({ provider: "higgsfield", model: "kling_4_0_flash", prompt: "The pot", params: {}, referenceAssetIds: [], ...more });

beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  ({ store, studio } = await openFilm([{ id: "kitchen", frameAssetId: "still", beats: [{ id: "b1", speaker: "Karen", line: "Is that my pot?", action: "The pot explodes" }] }]));
  await add("asset", "still", asset("board.png", "image"));
  await add("shot", "lid", { sceneId: "kitchen", order: "a0", beatIds: ["b1"], title: "The lid", camera: "Close", prompt: "", characterIds: [], params: {}, frames: 48 });
});
afterEach(() => {
  cleanup();
  store.close();
  go("/");
  vi.restoreAllMocks();
});

function show(): void {
  go(projectHref(PROJECT, { shot: "lid" }, "produce"));
  render(<StoreProvider store={store}><ProductionRoom projectId={PROJECT} /></StoreProvider>);
}
/** A yes with room for more, whose take a filter turned down. */
async function turnDown(id = "j1", more: { charged?: number; model?: string; provider?: string } = {}): Promise<void> {
  const { charged = 0, model = "kling_4_0_flash", provider = "higgsfield" } = more;
  await add("approval", `a-${id}`, { provider, shotIds: ["lid"], capCenticredits: 9000, basis: "", status: "approved", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "" });
  await add("job", id, { type: "generate", input: { quoteId: "q", shotId: "lid", takeId: `t-${id}`, recipe: recipe({ model, provider }) }, status: "failed", attempt: 1, error: "Its filter said no.", paid: { provider, model, approvalId: `a-${id}`, quoteCenticredits: 100, reservedCenticredits: 0, chargedCenticredits: charged, state: "refunded", moderation: "nsfw" } });
  await add("take", `t-${id}`, { shotId: "lid", number: store.list("take").length + 1, jobId: id, recipe: recipe({ model, provider }), status: "failed", reason: "Its filter said no." });
}
const prices = () => {
  const asked: QuoteRequest[] = [];
  vi.spyOn(store.api, "createJob").mockRejectedValue(new Error("Nobody there."));
  vi.spyOn(store.api, "quote").mockImplementation(async (quote) => {
    asked.push(quote);
    const referenceHashes = quote.items.map(({ recipe: { referenceAssetIds } }) => Object.fromEntries(referenceAssetIds.map((id) => [id, HASH])));
    await add("job", quote.id, { type: "quote", input: { items: quote.items }, status: "succeeded", attempt: 1, result: { centicredits: quote.items.map(() => 1875), referenceHashes } });
    return [];
  });
  return { asked, more: vi.spyOn(store.api, "addToApproval").mockResolvedValue([]), ask: vi.spyOn(store.api, "askApproval").mockResolvedValue([]), decide: vi.spyOn(store.api, "decideApproval").mockResolvedValue([]) };
};

describe("a take that a filter turned down", () => {
  it("says who blocked it and that it cost nothing, and asks for a new yes before somebody else gets it", async () => {
    await turnDown();
    const { asked, more, ask, decide } = prices();
    show();
    const card = within(await screen.findByRole("status", { name: "Turned down by a filter" }));
    expect(card.getByText("Blocked by Higgsfield safety filter (0 credits charged).")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(asked).toEqual([]);

    await userEvent.click(card.getByRole("button", { name: "Re-quote on Seedance 2.5" }));
    expect(shot().data.model).toBe("seedance_2_5");
    const dialog = within(await screen.findByRole("dialog"));
    const yes = await dialog.findByRole<HTMLButtonElement>("button", { name: "Approve 18.75 credits" });
    // There is room in the yes from before, and none of it is used.
    expect([more.mock.calls, ask.mock.calls, decide.mock.calls]).toEqual([[], [], []]);
    expect(asked.map(({ items }) => items.map(({ recipe: { model } }) => model))).toEqual([["seedance_2_5"]]);

    const sent = dialog.getByRole("region", { name: "Exactly what is sent" });
    expect(sent.querySelector(".approve-prompt")?.textContent).toBe(asked[0]?.items[0]?.recipe.prompt);
    expect(sent.textContent).toContain("The pot pops open softly.");
    expect(sent.textContent).toContain("“explodes” goes out as “pops open softly”. Your script stays as it is.");
    expect(sent.querySelector(".sent-hash")).toHaveProperty("title", `SHA-256 ${HASH}`);
    expect(store.get("beat", "b1")?.data.action).toBe("The pot explodes");

    await userEvent.click(yes);
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect(ask.mock.calls[0]?.[0]).toMatchObject({ quoteId: asked[0]?.id, capCenticredits: 1875 });
  });

  it("never goes out again on the yes from before, whatever he presses", async () => {
    await turnDown();
    const { more } = prices();
    const booking = bookingFor(store, PROJECT);
    await act(() => booking.shoot(["lid"]));
    expect(booking.get().asking).toBe("price");
    expect(more).not.toHaveBeenCalled();
    expect(booking.approvals(["lid"])).toEqual([]);
    // One that he gave since is for this.
    await add("approval", "z", { provider: "higgsfield", shotIds: ["lid"], capCenticredits: 9000, basis: "", status: "approved", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "" });
    expect(booking.approvals(["lid"]).map(({ id }) => id)).toEqual(["z"]);
  });

  it("shows the price when the studio knows of a no that this page doesn't", async () => {
    await add("approval", "a", { provider: "higgsfield", shotIds: ["lid"], capCenticredits: 9000, basis: "", status: "approved", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "" });
    const { more, asked } = prices();
    const booking = bookingFor(store, PROJECT);
    more.mockRejectedValueOnce(new RequestError(422, "It needs a new yes.", "needs_approval"));
    await act(() => booking.shoot(["lid"]));
    expect(more).toHaveBeenCalledTimes(1);
    expect(booking.get()).toMatchObject({ asking: "price", busy: false, quote: { id: asked[0]?.id } });
    expect(booking.get().trouble).toBeUndefined();
    // Any other no is still said.
    act(() => booking.close());
    more.mockRejectedValueOnce(new RequestError(422, "That approval is over.", "approval_over"));
    await act(() => booking.shoot(["lid"]));
    expect(booking.get()).toMatchObject({ asking: undefined, trouble: "That approval is over." });
  });

  it("holds for a line that a filter turned down as well", async () => {
    const approval = (beatIds: string[]): DataOf<"approval"> => ({ provider: "higgsfield", shotIds: [], beatIds, capCenticredits: 9000, basis: "", status: "approved", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "" });
    await add("approval", "v", approval(["b1"]));
    const booking = bookingFor(store, PROJECT);
    const lines = new Map([["b1", "voice"]]);
    expect(booking.approvals([], lines).map(({ id }) => id)).toEqual(["v"]);
    await add("job", "said", { type: "generate", input: { quoteId: "q", beatId: "b1", line: "Is that my pot?", recipe: recipe() }, status: "failed", attempt: 1, error: "No.", paid: { provider: "higgsfield", model: "m", approvalId: "v", quoteCenticredits: 15, reservedCenticredits: 0, chargedCenticredits: 0, state: "failed", moderation: "content_policy" } });
    expect(booking.approvals([], lines)).toEqual([]);
  });

  it("says what it cost all the same when the provider kept it", async () => {
    await turnDown("j1", { charged: 1875 });
    show();
    expect(await screen.findByText("Blocked by Higgsfield safety filter (18.75 credits charged).")).toBeTruthy();
  });

  it("still shows the moderation fallback when sibling takes under the same approval were cancelled after it", async () => {
    await turnDown("j1", { charged: 1875 });
    const siblingJob = {
      type: "generate" as const,
      input: { quoteId: "q", shotId: "lid", recipe: recipe() },
      status: "cancelled" as const,
      attempt: 1,
      error: "Stopped because a filter turned down this shot.",
      paid: { provider: "higgsfield", model: "kling_4_0_flash", approvalId: "a-j1", quoteCenticredits: 1875, reservedCenticredits: 0, chargedCenticredits: 0, state: "failed" as const },
    };
    await add("job", "j2", siblingJob);
    await add("take", "t-j2", { shotId: "lid", number: 2, jobId: "j2", recipe: recipe(), status: "failed", reason: "Stopped because a filter turned down this shot." });
    show();
    const card = within(await screen.findByRole("status", { name: "Turned down by a filter" }));
    expect(card.getByText("Blocked by Higgsfield safety filter (18.75 credits charged).")).toBeTruthy();
    expect(card.getByRole("button", { name: /Re-quote/ })).toBeTruthy();
  });

  it("goes to somebody with another filter each time, and to another provider only when that one is connected", async () => {
    await turnDown();
    expect(alternateFor(store, shot())?.id).toBe("seedance_2_5");
    await turnDown("j2", { model: "seedance_2_5" });
    expect(alternateFor(store, shot())?.id).toBe("veo3_1");
    await turnDown("j3", { model: "veo3_1" });
    expect(alternateFor(store, shot())?.id).toBe("happy_wan");
    await turnDown("j4", { model: "happy_wan" });
    expect(alternateFor(store, shot())).toMatchObject({ id: "kling4_0", provider: "higgsfield" });
    vi.spyOn(store.providers, "now", "get").mockReturnValue({ secrets: { storage: "file", connected: { fal: true } }, caps: [], trouble: null });
    expect(alternateFor(store, shot())).toMatchObject({ id: "kling/v4/image-to-video", provider: "fal" });
    // Blocked at fal.ai it goes back to somebody else, and says what that was in dollars.
    await turnDown("j5", { model: "kling/v4/image-to-video", provider: "fal" });
    show();
    expect(await screen.findByText("Blocked by fal.ai safety filter ($0.00 charged).")).toBeTruthy();
  });

  it("offers nobody outside in a private film", async () => {
    await turnDown();
    store.change("Keep it here", (tx) => tx.patch("project", PROJECT, { workspace: "private" }));
    show();
    const card = within(await screen.findByRole("status", { name: "Turned down by a filter" }));
    expect(card.queryByRole("button", { name: /Re-quote/ })).toBeNull();
    expect(card.getByRole("button", { name: "Change the prompt" })).toBeTruthy();
  });
});

describe("what the critic found", () => {
  const judged = async (critic: DataOf<"take">["critic"]) => {
    await add("asset", "clip", asset("clip.mp4", "video"));
    await add("take", "t1", { shotId: "lid", number: 1, assetId: "clip", recipe: { ...recipeNow(store, shot()) }, status: "ready", critic });
  };

  it("can be fixed here for nothing when the rest of the take is good, or with another take at its own price", async () => {
    await judged({ why: "Her look lands.", fix: "postfx", fixNote: "Black bars at the top and the bottom.", frames: [24, 36] });
    const { asked, more, decide } = prices();
    show();
    const row = within(await waitFor(() => document.querySelector<HTMLElement>(".take-critic") ?? expect.fail("Nothing was said.")));
    expect(row.getByText("Black bars at the top and the bottom.").textContent).toBe("Black bars at the top and the bottom. 1.0 to 1.5 s");
    await userEvent.click(row.getByRole("button", { name: "Fix locally with GPU Post-FX ($0)" }));
    const drawer = within(await screen.findByRole("complementary", { name: "Fix take 1 here" }));
    // It begins with what the critic said, and with the frames where that is.
    expect(drawer.getByText("Black bars at the top and the bottom.")).toBeTruthy();
    expect(drawer.getByRole("button", { name: "Your own shader" }).getAttribute("aria-pressed")).toBe("true");
    expect([drawer.getByRole("slider", { name: "Effects from" }), drawer.getByRole("slider", { name: "Effects until" })].map((one) => (one as HTMLInputElement).value)).toEqual(["24", "35"]);
    expect(asked).toEqual([]);
    const before = JSON.stringify(store.get("take", "t1")?.data);
    await userEvent.click(drawer.getByRole("button", { name: "Ask Paid AI with Matte" }));
    await screen.findByRole("button", { name: "Approve 18.75 credits" });
    expect([more.mock.calls, decide.mock.calls, asked.length]).toEqual([[], [], 1]);
    expect(JSON.stringify(store.get("take", "t1")?.data)).toBe(before);
  });

  it("says where it is, also when nobody looked and there is only what was measured", async () => {
    await judged({ why: "There is a black bar at the top.", fix: "postfx", fixNote: "There is a black bar at the top.", frames: [12, 24] });
    show();
    const row = await waitFor(() => document.querySelector<HTMLElement>(".take-critic") ?? expect.fail("Nothing was said."));
    expect(row.querySelector("p")?.textContent).toBe("1 There is a black bar at the top. 0.5 to 1.0 s");
    expect(row.querySelectorAll("p")).toHaveLength(1);
  });

  it("only takes another take when it is all of it", async () => {
    await judged({ why: "Nobody says the line.", isWrong: true, fix: "regenerate" });
    show();
    expect(await screen.findByRole("button", { name: "Regenerate take" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Post-FX/ })).toBeNull();
  });

  it("still can be fixed here in a private film, and nobody outside is asked for another", async () => {
    await judged({ why: "Fine.", fix: "postfx", fixNote: "It flickers." });
    store.change("Keep it here", (tx) => tx.patch("project", PROJECT, { workspace: "private" }));
    show();
    expect(await screen.findByRole("button", { name: "Fix locally with GPU Post-FX ($0)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Regenerate take" })).toBeNull();
  });
});
