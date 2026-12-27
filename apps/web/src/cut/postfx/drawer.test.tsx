// The effects drawer, on a clip of a cut and on a take, as the director uses it. The worker is the only one who isn't here, and its answers are played.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ProjectFilm, useProjectFilm } from "../../player";
import { type DataOf, type EditableKind, type EngineInputs, engineInputs, type PostFxResult, type Section } from "../../protocol";
import { listenForKeys } from "../../shell/commands";
import { go, useSpot } from "../../shell/router";
import { type Store, StoreProvider } from "../../store";
import { openFilm, PROJECT } from "../../test/film";
import type { FakeStudio } from "../../test/studio";
import CutRoom from "../CutRoom";
import { between, stretches } from "./Drawer";
import { nextFor } from "./fixes";
import { draftKey, readDraft } from "./fix";

let store: Store;
let studio: FakeStudio;
let film: ProjectFilm;
let stopKeys: () => void;
const [OLD, NEW, OTHER, LOGO] = [0, 1, 2, 3].map((one) => `01a29cb8-190a-7405-b935-652e28049bb${one}`) as [string, string, string, string];
const [SHOT, CUT] = ["01a29cb8-190a-7405-b935-652e28049bc0", "01a29cb8-190a-7405-b935-652e28049bc1"];
const HASH = "ab".repeat(32);

const video = (name: string, more: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({ sha256: name, name: `${name}.mp4`, mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { proxy: name, poster: `${name}-poster` }, frames: 96, fps: 24, width: 1280, height: 720, ...more });
const clip = (id: string, assetId: string): Section => ({ id, type: "clip", assetId, in: 12, frames: 48, fit: "cover", muted: true, sceneId: "kitchen" });
const cutOf = (status: DataOf<"cut">["status"]): DataOf<"cut"> => ({ name: "Cut 1", number: 1, status, sections: [clip("one", OLD)], basis: {}, format: { width: 1920, height: 1080, fps: 24 }, mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 } });

async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>): Promise<void> {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId: PROJECT, data }] });
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}

beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLElement.prototype.checkVisibility ??= () => true;
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  HTMLMediaElement.prototype.load = () => undefined;
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
  ({ store, studio } = await openFilm([{ id: "kitchen", title: "Kitchen" }]));
  stopKeys = listenForKeys();
  await add("shot", SHOT, { sceneId: "kitchen", order: "a0", beatIds: [], title: "The lid", camera: "", prompt: "A lid flies up.", characterIds: [], params: {}, frames: 48 });
  for (const [id, name] of [[OLD, "old"], [OTHER, "other"]] as const) await add("asset", id, video(name));
  await add("asset", LOGO, { ...video("logo"), media: "image", mime: "image/png", name: "logo.png" });
  const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: {}, referenceAssetIds: [] };
  await add("take", "t1", { shotId: SHOT, number: 1, assetId: OLD, recipe, status: "ready" });
  await add("take", "t2", { shotId: SHOT, number: 2, assetId: OTHER, recipe, status: "ready" });
});
afterEach(() => {
  cleanup();
  stopKeys();
  store.close();
  localStorage.clear();
  go("/");
  vi.restoreAllMocks();
});

/** What the worker was asked for, and a way to answer it. */
function worker() {
  const asked: { id: string; input: EngineInputs["postfx"] }[] = [];
  const paid = [vi.spyOn(store.api, "quote").mockRejectedValue(new Error("no")), vi.spyOn(store.api, "askApproval"), vi.spyOn(store.api, "addToApproval")];
  vi.spyOn(store.api, "createJob").mockImplementation(async ({ id = "", type, input }) => {
    expect(type).toBe("postfx");
    expect(engineInputs.postfx.parse(input)).toEqual(input);
    asked.push({ id, input: input as EngineInputs["postfx"] });
    await add("job", id, { type, input: input as Record<string, unknown>, status: "queued", attempt: 0 });
    return [];
  });
  const answer = async (id: string, result: PostFxResult): Promise<void> => {
    const { rev = 0 } = store.get("job", id) ?? {};
    await studio.write({ label: "Done", ops: [{ op: "patch", id, baseRev: rev, patch: { status: "succeeded", result } }] });
    await waitFor(() => expect(store.get("job", id)?.data.status).toBe("succeeded"));
  };
  return { asked, paid, answer };
}

function Room() {
  film = useProjectFilm(PROJECT);
  const cutId = useSpot((at) => at.cut);
  useLayoutEffect(() => film.show(cutId), [cutId]);
  return <CutRoom projectId={PROJECT} />;
}
async function edit(status: DataOf<"cut">["status"] = "draft"): Promise<ReturnType<typeof within>> {
  await add("cut", CUT, cutOf(status));
  go(`/p/${PROJECT}/edit?cut=${CUT}`);
  render(<StoreProvider store={store}><Room /></StoreProvider>);
  return openDrawer();
}
async function openDrawer(): Promise<ReturnType<typeof within>> {
  await userEvent.click(await screen.findByRole("button", { name: "Fix with Code ($0)" }));
  return within(await screen.findByRole("complementary", { name: "Fix clip here" }));
}
const valueOf = (one: HTMLElement): string => (one as HTMLInputElement).value;
const shown = (id: string): string | undefined => {
  const section = store.get("cut", id)?.data.sections[0];
  return section && section.type !== "card" ? section.assetId : undefined;
};
const apply = (drawer: ReturnType<typeof within>) => drawer.getByRole("button", { name: "Apply as New Version ($0)" });

describe("effects on a clip of the cut", () => {
  /** Asks for a vignette on the clip that is up, and closes the drawer. */
  async function asked(drawer: ReturnType<typeof within>, from: ReturnType<typeof worker>): Promise<string> {
    await userEvent.click(drawer.getByRole("button", { name: "Vignette" }));
    await userEvent.click(apply(drawer));
    await waitFor(() => expect(from.asked).toHaveLength(1));
    await userEvent.click(drawer.getByRole("button", { name: "Close the effects" }));
    return from.asked[0]?.id ?? "";
  }

  it("are asked for with the frames that the cut shows, and take its place once they are there. Undo takes them back", async () => {
    const { asked, paid, answer } = worker();
    const drawer = await edit();
    expect(["Effects from", "Effects until", "Frame"].map((name) => valueOf(drawer.getByRole("slider", { name })))).toEqual(["12", "59", "12"]);
    expect((apply(drawer) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(drawer.getByRole("button", { name: "Vignette" }));
    await userEvent.click(apply(drawer));
    await waitFor(() => expect(asked).toHaveLength(1));
    const { id = "", input } = asked[0] ?? {};
    expect(input).toMatchObject({ range: [12, 60], cutId: CUT, sectionId: "one", shotId: SHOT, stack: { ref: { number: 1 }, nodes: [{ type: "source", assetId: OLD }, { type: "vignette" }] } });
    expect(input?.preview).toBeUndefined();
    expect((apply(drawer) as HTMLButtonElement).disabled).toBe(true);

    // Closed meanwhile, it lands all the same.
    await userEvent.click(drawer.getByRole("button", { name: "Close the effects" }));
    expect(screen.getByText(/Putting effects on it/)).toBeTruthy();
    await answer(id, { assetId: NEW, fxStackHash: HASH, newTakeId: OTHER });
    expect(shown(CUT)).toBe(OLD);
    await add("asset", NEW, video("new"));
    await waitFor(() => expect(shown(CUT)).toBe(NEW));
    expect(store.get("cut", CUT)?.data.sections[0]).toMatchObject({ in: 12, frames: 48 });
    await act(async () => void (await store.undo()));
    await waitFor(() => expect(shown(CUT)).toBe(OLD));
    await add("asset", LOGO.replace(/.$/, "9"), video("noise"));
    expect(shown(CUT), "It doesn't come back by itself.").toBe(OLD);
    for (const spent of paid) expect(spent).not.toHaveBeenCalled();
  });

  it("leave the clip framed, held and heard as he has it", async () => {
    const from = worker();
    const mine = { ...clip("one", OLD), fit: "contain", muted: false, hold: true, focus: { x: 0.2, y: 0.7 } } as Section;
    await add("cut", CUT, { ...cutOf("draft"), sections: [mine] });
    go(`/p/${PROJECT}/edit?cut=${CUT}`);
    render(<StoreProvider store={store}><Room /></StoreProvider>);
    const id = await asked(await openDrawer(), from);
    await add("asset", NEW, video("new"));
    await from.answer(id, { assetId: NEW, fxStackHash: HASH });
    await waitFor(() => expect(shown(CUT)).toBe(NEW));
    expect(store.get("cut", CUT)?.data.sections).toEqual([{ ...mine, assetId: NEW }]);
  });

  it("make a new version of an approved cut, and leave that one alone", async () => {
    const { asked, answer } = worker();
    const drawer = await edit("approved");
    const before = JSON.stringify(store.get("cut", CUT)?.data);
    await userEvent.click(drawer.getByRole("button", { name: "Grain" }));
    await userEvent.click(apply(drawer));
    await waitFor(() => expect(asked).toHaveLength(1));
    await add("asset", NEW, video("new"));
    await answer(asked[0]?.id ?? "", { assetId: NEW, fxStackHash: HASH });
    await waitFor(() => expect(store.list("cut", PROJECT)).toHaveLength(2));
    expect(JSON.stringify(store.get("cut", CUT)?.data)).toBe(before);
    const next = store.list("cut", PROJECT).find(({ id }) => id !== CUT);
    expect([next?.data.parentId, shown(next?.id ?? "")]).toEqual([CUT, NEW]);
  });

  const places = () => Object.keys(localStorage).filter((key) => key.startsWith("alm.landing.") && localStorage.getItem(key)?.startsWith("{"));

  it("find their place after the page was opened anew, and only once", async () => {
    const from = worker();
    const id = await asked(await edit(), from);
    expect(places()).toEqual([`alm.landing.${id}`]);
    cleanup();
    await add("asset", NEW, video("new"));
    await from.answer(id, { assetId: NEW, fxStackHash: HASH });
    expect(shown(CUT)).toBe(OLD);
    render(<StoreProvider store={store}><Room /></StoreProvider>);
    await waitFor(() => expect(shown(CUT)).toBe(NEW));
    expect(places()).toEqual([]);
    await act(async () => void (await store.undo()));
    await waitFor(() => expect(shown(CUT)).toBe(OLD));
    cleanup();
    render(<StoreProvider store={store}><Room /></StoreProvider>);
    await screen.findByRole("button", { name: "Fix with Code ($0)" });
    expect(shown(CUT), "An undo stays undone.").toBe(OLD);
  });

  it("go into the cut they were asked for in, and never into another one that is up by then", async () => {
    const from = worker();
    const id = await asked(await edit(), from);
    const second = "01a29cb8-190a-7405-b935-652e28049bc2";
    await add("cut", second, { ...cutOf("draft"), number: 2, name: "Cut 2" });
    act(() => go(`/p/${PROJECT}/edit?cut=${second}`));
    await screen.findByRole("button", { name: /Cut 2/ });
    await add("asset", NEW, video("new"));
    await from.answer(id, { assetId: NEW, fxStackHash: HASH });
    await add("asset", LOGO.replace(/.$/, "8"), video("noise"));
    expect([shown(CUT), shown(second), places().length]).toEqual([OLD, OLD, 1]);
    act(() => go(`/p/${PROJECT}/edit?cut=${CUT}`));
    await waitFor(() => expect(shown(CUT)).toBe(NEW));
    expect([shown(second), places()]).toEqual([OLD, []]);
  });

  it("are given up once he shows something else there himself", async () => {
    const from = worker();
    const id = await asked(await edit(), from);
    await userEvent.click(screen.getByRole("button", { name: "Take 2" }));
    await waitFor(() => expect(shown(CUT)).toBe(OTHER));
    await waitFor(() => expect(places()).toEqual([]));
    await userEvent.click(screen.getByRole("button", { name: "Take 1" }));
    await waitFor(() => expect(shown(CUT)).toBe(OLD));
    await add("asset", NEW, video("new"));
    await from.answer(id, { assetId: NEW, fxStackHash: HASH });
    await add("asset", LOGO.replace(/.$/, "8"), video("noise"));
    expect(shown(CUT)).toBe(OLD);
  });

  it("wait for a file that isn't ready yet, and are given up when there is none", async () => {
    const from = worker();
    const id = await asked(await edit(), from);
    const place = { projectId: PROJECT, cutId: CUT, sectionId: "one", assetId: OLD };
    expect(nextFor(store, id, place)).toEqual({ type: "wait" });
    expect(nextFor(store, "another", { ...place, sectionId: "gone" })).toEqual({ type: "forget" });
    expect(nextFor(store, "another", { ...place, cutId: "gone" })).toEqual({ type: "forget" });
    expect(nextFor(store, "another", { ...place, cutId: "gone", projectId: "not here yet" })).toEqual({ type: "wait" });
    await add("asset", NEW, video("new", { derived: {} }));
    await from.answer(id, { assetId: NEW, fxStackHash: HASH });
    expect([nextFor(store, id, place), places().length]).toEqual([{ type: "wait" }, 1]);
    // The page may have started from nothing, and then it hears of no job that is over. A take says whose it is.
    await add("asset", LOGO.replace(/.$/, "7"), video("other-result"));
    const recipe = { provider: "alm", model: "post-fx", prompt: "", params: {}, referenceAssetIds: [] };
    await add("take", "t9", { shotId: SHOT, number: 9, assetId: LOGO.replace(/.$/, "7"), jobId: "unheard", recipe, status: "ready" });
    expect(nextFor(store, "unheard", place)).toMatchObject({ type: "land", made: LOGO.replace(/.$/, "7") });
    await add("job", "lost", { type: "postfx", input: from.asked[0]?.input ?? {}, status: "succeeded", attempt: 1, result: { fxStackHash: HASH, lowConfidenceFrames: [3] } });
    expect(nextFor(store, "lost", place)).toEqual({ type: "forget" });
    await add("job", "broken", { type: "postfx", input: from.asked[0]?.input ?? {}, status: "failed", attempt: 1, error: "No." });
    expect(nextFor(store, "broken", place)).toEqual({ type: "forget" });
  });

  it("can be looked at first, and what is to look at never gets into the cut", async () => {
    const { asked, answer } = worker();
    const drawer = await edit();
    await userEvent.click(drawer.getByRole("button", { name: "Grade" }));
    for (const [index, [name, preview]] of ([["Export split-wipe", "splitWipe"], ["Export 0.5× slow-mo review", "slowMo"]] as const).entries()) {
      await userEvent.click(drawer.getByRole("button", { name }));
      await waitFor(() => expect(asked).toHaveLength(index + 1));
      expect(asked[index]?.input).toMatchObject({ preview, stack: { ref: { number: index + 1 } } });
      const made = `${NEW.slice(0, -1)}${index + 4}`;
      await add("asset", made, video(`review-${index}`));
      await answer(asked[index]?.id ?? "", { assetId: made, previewAssetId: made, fxStackHash: HASH });
      await waitFor(() => expect(drawer.getByLabelText("The clip to look at").getAttribute("src")).toBe(`/media/review-${index}`));
    }
    expect(asked[1]?.input.stack.ref.previousId).toBe(asked[0]?.input.stack.ref.id);
    expect(shown(CUT)).toBe(OLD);
  });

  it("ask him where the logo is in the frames in which ALM lost it, and never go on without", async () => {
    const { asked, answer } = worker();
    const drawer = await edit();
    await userEvent.click(drawer.getByRole("button", { name: "Logo repair" }));
    expect(drawer.getByText("Choose the picture that goes on.")).toBeTruthy();
    await userEvent.click(drawer.getByRole("button", { name: "Choose the picture" }));
    await userEvent.click(await screen.findByTitle("logo.png"));
    expect((apply(drawer) as HTMLButtonElement).disabled).toBe(true);
    drawer.getByRole("button", { name: "Top left corner" }).focus();
    await userEvent.keyboard("{ArrowRight}{Shift>}{ArrowDown}{/Shift}");
    expect(within(drawer.getByRole("list", { name: "Pins" })).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(apply(drawer));
    await waitFor(() => expect(asked).toHaveLength(1));
    const node = asked[0]?.input.stack.nodes[1];
    expect(node).toMatchObject({ type: "logoRepair", assetId: LOGO, pins: [{ frame: 12 }] });
    const [x = 0, y = 0] = node?.type === "logoRepair" ? (node.pins[0]?.corners[0] ?? []) : [];
    expect([x, y].map((one) => Math.round(one * 1000))).toEqual([354, 382]);

    await answer(asked[0]?.id ?? "", { fxStackHash: HASH, lowConfidenceFrames: [30, 31, 32, 40] });
    const lost = within(await drawer.findByRole("alert"));
    expect(lost.getByText(/ALM lost the logo in 4 frames, so nothing was made/)).toBeTruthy();
    expect(lost.getAllByRole("button").map((one) => one.textContent)).toEqual(["Frames 31 to 33 0:01:06", "Frame 41 0:01:16"]);
    await userEvent.click(lost.getByRole("button", { name: /Frames 31 to 33/ }));
    expect(valueOf(drawer.getByRole("slider", { name: "Frame" }))).toBe("31");
    await userEvent.click(drawer.getByRole("button", { name: "Pin it in frame 32" }));
    await userEvent.click(apply(drawer));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.input.stack.nodes[1]).toMatchObject({ pins: [{ frame: 12 }, { frame: 31 }] });
    expect(shown(CUT)).toBe(OLD);
  });

  it("keep a shader he is in the middle of, and say what is wrong with it while he writes", async () => {
    const { asked } = worker();
    const drawer = await edit();
    await userEvent.click(drawer.getByRole("button", { name: "Your own shader" }));
    const code = drawer.getByRole("textbox", { name: "The shader, in WGSL" });
    expect(drawer.getByText(/Nothing is wrong with it/)).toBeTruthy();
    await userEvent.clear(code);
    await userEvent.type(code, "@fragment fn main() -> @location(0) vec4f {{ while (true) {{ } return vec4f(1.0); }");
    expect(drawer.getByText(/ALM can't tell when a `while` ends/)).toBeTruthy();
    expect((apply(drawer) as HTMLButtonElement).disabled).toBe(true);
    // The page goes away without a word, as it does when a browser is killed.
    const typed = valueOf(code);
    cleanup();
    expect(readDraft(draftKey({ assetId: OLD, cutId: CUT, sectionId: "one" }))?.settings).toMatchObject([{ type: "wgsl", source: typed }]);
    render(<StoreProvider store={store}><Room /></StoreProvider>);
    expect(valueOf((await openDrawer()).getByRole("textbox", { name: "The shader, in WGSL" }))).toBe(typed);
    expect(asked).toEqual([]);
  });

  it("take a part of another take, and get to anybody paid only through the price", async () => {
    const { asked, paid } = worker();
    const drawer = await edit();
    await userEvent.click(drawer.getByRole("button", { name: "Part of another take" }));
    await userEvent.click(drawer.getByRole("button", { name: "Take 2" }));
    drawer.getByRole("button", { name: "Bottom right of where it is" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    await userEvent.click(apply(drawer));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.input.stack.nodes).toMatchObject([{ type: "source", assetId: OLD }, { type: "source", assetId: OTHER }, { type: "blend", input: "clip", over: "other", amount: 1, mode: "normal", region: { x: 0.25, y: 0.25 } }]);
    const [quote, approve, start] = paid;
    expect(quote).not.toHaveBeenCalled();
    await userEvent.click(drawer.getByRole("button", { name: "Ask Paid AI with Matte" }));
    // It only asks what one costs.
    await waitFor(() => expect(quote).toHaveBeenCalledOnce());
    expect([approve?.mock.calls, start?.mock.calls]).toEqual([[], []]);
  });

  it("never offer anybody outside in a private film", async () => {
    store.change("Keep it here", (tx) => tx.patch("project", PROJECT, { workspace: "private" }));
    const drawer = await edit();
    expect(drawer.queryByRole("button", { name: "Ask Paid AI with Matte" })).toBeNull();
    expect(drawer.getByRole("button", { name: "Grade" })).toBeTruthy();
  });
});

describe("the sums of the drawer", () => {
  it("put frames together, and keep a place inside the picture", () => {
    expect(stretches([3, 4, 5, 9, 11, 12])).toEqual([[3, 5], [9, 9], [11, 12]]);
    for (let at = 0; at < 200; at++) {
      const [left, top, right, bottom] = [at / 211, at / 307, Math.min(1, at / 211 + 0.7123), 1];
      const { x, y, w, h } = between(left, top, right, bottom);
      expect(x + w <= 1 && y + h <= 1 && w > 0 && h > 0, `${left} ${top}`).toBe(true);
    }
  });
});
