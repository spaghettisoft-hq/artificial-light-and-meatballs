import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataOf, EditableKind, QuoteRequest, Section } from "../../protocol";
import { type ProjectFilm, useProjectFilm } from "../../player";
import { bookingFor } from "../../production/booking";
import { listenForKeys } from "../../shell/commands";
import { go, here, useSpot } from "../../shell/router";
import { RequestError, type Store, StoreProvider } from "../../store";
import { openFilm, PROJECT, settled } from "../../test/film";
import type { FakeStudio } from "../../test/studio";
import CutRoom from "../CutRoom";
import { type ClipAction, extraClipActions } from "./clip-actions";
import { shotFor, takesFor } from "./takes";

const OURS = [...extraClipActions];
let store: Store;
let studio: FakeStudio;
let film: ProjectFilm;
let stopKeys: () => void;

const video = (id: string): DataOf<"asset"> => ({ sha256: id, name: `${id}.mp4`, mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { proxy: id, poster: `${id}-poster` }, frames: 480, fps: 24 });
const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: {}, referenceAssetIds: [] };
const shot = (sceneId: string, order = "a0"): DataOf<"shot"> => ({ sceneId, order, beatIds: [], title: "The lid", camera: "", prompt: "A lid flies up.", characterIds: [], params: {}, frames: 48 });
const clip = (id: string, assetId: string, sceneId?: string): Section => ({ id, type: "clip", assetId, in: 0, frames: 48, fit: "cover", muted: true, ...(sceneId && { sceneId }) });
const card: Section = { id: "card", type: "card", template: "title", text: { title: "The End" }, frames: 48, sceneId: "kitchen" };

async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>): Promise<void> {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId: PROJECT, data }] });
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const take = (id: string, number: number, more: Partial<DataOf<"take">> = {}) => add("take", id, { shotId: "lid", number, recipe, status: "ready", ...more });
const paid = (state: "unknown" | "submitted" | "failed"): DataOf<"job">["paid"] => ({ provider: "higgsfield", model: "kling4_0", quoteCenticredits: 1875, reservedCenticredits: 1875, state });

beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLElement.prototype.checkVisibility ??= () => true;
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  ({ store, studio } = await openFilm([{ id: "kitchen", title: "Kitchen" }, { id: "porch", title: "Porch" }]));
  stopKeys = listenForKeys();
  await add("shot", "lid", shot("kitchen"));
  for (const id of ["old", "new", "stock"]) await add("asset", id, video(id));
  await take("t1", 1, { assetId: "old" });
});
afterEach(() => {
  cleanup();
  stopKeys();
  extraClipActions.splice(0, extraClipActions.length, ...OURS);
  store.close();
  go("/");
  vi.restoreAllMocks();
});

const cutOf = (sections: Section[], status: DataOf<"cut">["status"] = "draft"): DataOf<"cut"> => ({ name: "Cut 1", number: 1, status, sections, basis: {}, format: { width: 1920, height: 1080, fps: 24 }, mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 } });

function Room() {
  film = useProjectFilm(PROJECT);
  const cutId = useSpot((at) => at.cut);
  useLayoutEffect(() => film.show(cutId), [cutId]);
  return <CutRoom projectId={PROJECT} />;
}

/** Edit, with a cut that shows the old take and then something else. */
async function edit(status: DataOf<"cut">["status"] = "draft", sections = [clip("one", "old", "kitchen"), card, clip("three", "stock")]): Promise<void> {
  await add("cut", "cut", cutOf(sections, status));
  go(`/p/${PROJECT}/edit?cut=cut`);
  render(<StoreProvider store={store}><Room /></StoreProvider>);
  await screen.findByRole("button", { name: /Split/ });
}
const button = () => screen.queryByRole("button", { name: /Regenerate clip/ });
const at = (frame: number) => act(() => film.player.seek(frame));

/** The studio prices whatever it is asked for at 18.75 credits. */
function prices() {
  const asked: QuoteRequest[] = [];
  vi.spyOn(store.api, "quote").mockImplementation(async (quote) => {
    asked.push(quote);
    await add("job", quote.id, { type: "quote", input: { items: quote.items }, status: "succeeded", attempt: 1, result: { centicredits: quote.items.map(() => 1875) } });
    return [];
  });
  const ask = vi.spyOn(store.api, "askApproval").mockResolvedValue([]);
  const decide = vi.spyOn(store.api, "decideApproval").mockResolvedValue([]);
  const start = vi.spyOn(store.api, "addToApproval").mockResolvedValue([]);
  return { asked, ask, decide, start };
}

describe("the shot behind a section", () => {
  const nameOf = (section: Section | undefined) => shotFor(store, PROJECT, section)?.id;

  it("is the one of its take, or the only one of its scene", async () => {
    expect(nameOf(clip("a", "old"))).toBe("lid");
    expect(nameOf({ id: "b", type: "still", assetId: "drawing", frames: 24, sceneId: "kitchen" })).toBe("lid");
    // One he turned down is still a take of its shot.
    await take("t2", 2, { assetId: "new", status: "rejected" });
    expect(nameOf(clip("a", "new"))).toBe("lid");
  });

  it("is nobody's for a card, a library clip, a scene without shots or one with several", async () => {
    for (const section of [undefined, card, clip("a", "stock"), clip("a", "stock", "porch"), clip("a", "stock", "gone")]) expect(nameOf(section)).toBeUndefined();
    await add("shot", "spoon", shot("kitchen", "a1"));
    expect(nameOf(clip("a", "stock", "kitchen"))).toBeUndefined();
    // Its own take still says which it is.
    expect(nameOf(clip("a", "old", "kitchen"))).toBe("lid");
  });

  it("goes by the scene when two shots have the same file, and is gone with its shot", async () => {
    await add("shot", "door", shot("porch"));
    await add("take", "copy", { shotId: "door", number: 1, assetId: "old", recipe, status: "ready" });
    expect([nameOf(clip("a", "old", "kitchen")), nameOf(clip("a", "old", "porch"))]).toEqual(["lid", "door"]);
    store.change("Delete", (tx) => tx.delete("door"));
    expect(nameOf(clip("a", "old", "porch"))).toBeUndefined();
  });

  it("is never guessed when a file belongs to two shots", async () => {
    await add("shot", "spoon", shot("kitchen", "a1"));
    await add("take", "copy", { shotId: "spoon", number: 1, assetId: "old", recipe, status: "ready" });
    for (const section of [clip("a", "old", "kitchen"), clip("a", "old")]) expect(nameOf(section)).toBeUndefined();
    // Two takes of one shot are still that shot's.
    await take("t2", 2, { assetId: "new" });
    await take("t3", 3, { assetId: "new" });
    expect([nameOf(clip("a", "new", "kitchen")), nameOf(clip("a", "new"))]).toEqual(["lid", "lid"]);
  });

  it("is never one of another scene", async () => {
    // The file is a take of the kitchen, and the section says it is the porch.
    expect(nameOf(clip("a", "old", "porch"))).toBeUndefined();
    await add("shot", "door", shot("porch"));
    expect(nameOf(clip("a", "old", "porch"))).toBe("door");
    expect(takesFor(store, PROJECT, clip("a", "old", "porch"))).toEqual([]);
    await add("shot", "bench", shot("porch", "a1"));
    expect(nameOf(clip("a", "old", "porch"))).toBeUndefined();
  });

  it("has its newest takes to choose from, however many there are", async () => {
    for (let number = 2; number <= 12; number++) {
      await add("asset", `file${number}`, video(`file${number}`));
      await take(`n${number}`, number, { assetId: `file${number}` });
    }
    expect(takesFor(store, PROJECT, clip("a", "old")).map(({ data }) => data.number)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
});

describe("Regenerate clip", () => {
  it("is there for a clip that was shot, and not for a card or a file from the library", async () => {
    await edit();
    expect(button()).not.toBeNull();
    at(50);
    await waitFor(() => expect(button()).toBeNull());
    at(100);
    expect(button()).toBeNull();
    at(0);
    await waitFor(() => expect(button()).not.toBeNull());
  });

  it("isn't there when the clip on screen could be one of two shots", async () => {
    await add("shot", "spoon", shot("kitchen", "a1"));
    await add("take", "copy", { shotId: "spoon", number: 1, assetId: "old", recipe, status: "ready" });
    await edit();
    expect(button()).toBeNull();
    await userEvent.keyboard("{Shift>}t{/Shift}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([["draft", 1], ["approved", 2]] as const)("asks who gets how much for what, buys exactly that, and shows the new take in a cut that is %s", async (status, cuts) => {
    const { asked, ask, decide, start } = prices();
    // A budget that would cover it never buys it by itself.
    await add("approval", "budget", { provider: "higgsfield", shotIds: ["lid"], capCenticredits: 100_000, basis: "", status: "approved", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "" });
    await edit(status);
    const before = JSON.stringify(store.get("cut", "cut"));
    await userEvent.click(button()!);
    const dialog = await screen.findByRole("dialog", { name: "Regenerate clip" });
    const yes = await within(dialog).findByRole<HTMLButtonElement>("button", { name: "Approve 18.75 credits" });
    expect(dialog.textContent).toContain("to Higgsfield");
    expect(within(dialog).getByRole("region", { name: "Exactly what is sent" }).textContent).toContain("A lid flies up.");
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(asked.map(({ items }) => items)).toMatchObject([[{ shotId: "lid", recipe: { prompt: expect.stringContaining("A lid flies up.") } }]]);
    expect([ask, decide, start].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    // The film goes on to another shot, and the question is still about this one.
    at(50);
    await waitFor(() => expect(button()).toBeNull());
    expect(yes.isConnected).toBe(true);
    await userEvent.click(yes);
    await waitFor(() => expect(decide).toHaveBeenCalledExactlyOnceWith(expect.any(String), { decision: "approved", capCenticredits: 1875 }));
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ quoteId: asked[0]?.id, capCenticredits: 1875, reason: "Regenerate clip from Edit", basis: expect.stringMatching(/^From Edit, as of change/) }));
    expect(start).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    // It is on its way, and nothing else can be ordered meanwhile.
    at(0);
    await add("job", "making", { type: "generate", input: { shotId: "lid" }, status: "running", attempt: 1, progress: { fraction: 0.4, message: "Rendering at Higgsfield" }, paid: paid("submitted") });
    await take("t2", 2, { jobId: "making", status: "waiting" });
    expect(await screen.findByText("Rendering at Higgsfield")).toBeTruthy();
    expect(button()).toBeNull();
    expect(screen.queryByRole("list", { name: "Takes of this shot" })).toBeNull();

    // It lands with the others, and the cut is as it was until he takes it.
    await studio.write({ label: "Done", ops: [{ op: "patch", id: "making", baseRev: 1, patch: { status: "succeeded", progress: null, paid: { ...paid("submitted"), state: "succeeded" } } }, { op: "patch", id: "t2", baseRev: 1, patch: { status: "ready", assetId: "new" } }] });
    const takes = await screen.findByRole("list", { name: "Takes of this shot" });
    expect(JSON.stringify(store.get("cut", "cut"))).toBe(before);
    expect(button()).not.toBeNull();
    await userEvent.click(within(takes).getByRole("button", { name: "Take 2" }));
    await settled(store);
    const all = store.list("cut", PROJECT);
    expect(all).toHaveLength(cuts);
    const next = all.find(({ id }) => status === "draft" || id !== "cut");
    expect(next?.data).toMatchObject({ status: "draft", sections: [{ assetId: "new", frames: 48, sceneId: "kitchen" }, { id: "card" }, { assetId: "stock" }] });
    if (status === "approved") {
      expect(JSON.stringify(store.get("cut", "cut"))).toBe(before);
      expect(next?.data.parentId).toBe("cut");
      expect(here()).toMatchObject({ at: { cut: next?.id } });
    }
    // The one before is a press away.
    await userEvent.click(within(screen.getByRole("list", { name: "Takes of this shot" })).getByRole("button", { name: "Take 1" }));
    expect(store.list("cut", PROJECT)).toHaveLength(cuts);
  });

  it("offers the first take of a scene that is only a drawing in the cut", async () => {
    await add("asset", "drawing", { ...video("drawing"), media: "image", mime: "image/png" });
    await edit("draft", [{ id: "one", type: "still", assetId: "drawing", sceneId: "kitchen", frames: 48 }]);
    expect(within(await screen.findByRole("list", { name: "Takes of this shot" })).getAllByRole("button")).toHaveLength(1);
  });

  it("buys nothing while an earlier try may have been charged, and asks him what it cost", async () => {
    const { asked } = prices();
    await add("job", "lost", { type: "generate", input: { shotId: "lid" }, status: "failed", attempt: 1, error: "The reply was lost.", paid: paid("unknown") });
    await take("t2", 2, { jobId: "lost", status: "waiting" });
    const settle = vi.spyOn(store.api, "settleJob").mockResolvedValue([]);
    await edit();
    expect(button()).toBeNull();
    await userEvent.keyboard("{Shift>}t{/Shift}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked).toEqual([]);
    expect(screen.getByText(/The reply was lost\. 18\.75 credits stay set aside/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "It never charged" }));
    expect(settle).toHaveBeenCalledWith("lost", 0);
  });

  it("says why the last try came to nothing, and can be asked again", async () => {
    prices();
    await take("t2", 2, { status: "failed", reason: "The filter refused it. Change the prompt." });
    await edit();
    expect(screen.getByText("The filter refused it. Change the prompt.")).toBeTruthy();
    await userEvent.keyboard("{Shift>}t{/Shift}");
    expect(await screen.findByRole("dialog", { name: "Regenerate clip" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Change the prompt" }));
    expect(here()).toMatchObject({ room: "produce", at: { shot: "lid" } });
  });

  it("never lets a private film out, and says so where he asked", async () => {
    const why = "This film is in your Private workspace, so it can only use a local model on this computer.";
    vi.spyOn(store.api, "quote").mockRejectedValue(new RequestError(422, why));
    await edit();
    await userEvent.click(button()!);
    const dialog = await screen.findByRole("dialog", { name: "Regenerate clip" });
    expect(await within(dialog).findByText(why)).toBeTruthy();
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Approve" }).disabled).toBe(true);
  });

  it("doesn't take over a question that was left open in another room", async () => {
    prices();
    await add("shot", "spoon", shot("porch"));
    const booking = bookingFor(store, PROJECT);
    await booking.showPrice(["lid", "spoon"]);
    expect(booking.get().asking).toBe("price");
    await edit();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(booking.get().asking).toBeUndefined();
  });

  it("has room beside it for what else can be done to a clip", async () => {
    expect(extraClipActions.map(({ label }) => label)).toEqual(["Fix with Code ($0)"]);
    const run = vi.fn<ClipAction["run"]>();
    extraClipActions.push({ id: "tidy", label: "Tidy it", does: "Tidies it on this computer", run }, { id: "never", label: "Not for this", does: "", isFor: ({ shot: made }) => made === undefined, run });
    await edit();
    const group = screen.getByRole("group", { name: "This clip" });
    expect(within(group).getAllByRole("button").map((one) => one.textContent)).toEqual([expect.stringContaining("Regenerate clip"), "Fix with Code ($0)", "Tidy it"]);
    await userEvent.click(within(group).getByRole("button", { name: "Tidy it" }));
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ projectId: PROJECT, shot: store.get("shot", "lid"), section: expect.objectContaining({ assetId: "old" }) }));
  });
});
