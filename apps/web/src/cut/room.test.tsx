import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataOf } from "../protocol";
import { type ProjectFilm, useProjectFilm } from "../player";
import { useStageSlot } from "../player/project/stage-slot";
import PublishRoom from "../publish/PublishRoom";
import { commandsNow, listenForKeys } from "../shell/commands";
import { CUT_IT } from "../shell/NextRoom";
import { go, here, useSpot } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openCold, openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { makeCut, saveEdit } from "./actions";
import CutRoom from "./CutRoom";
import { choose, GUEST_PAGE } from "./export/choices";
import { makeVersion } from "./family/child";
import { makeShort } from "./family/shorts";

let store: Store;
let studio: FakeStudio;
let film: ProjectFilm;
let stopKeys: () => void;

/** What the room puts on the picture. It shows the cut in the address, as the stage does. */
function OnStage() {
  film = useProjectFilm(PROJECT);
  const { instead, over, dock } = useStageSlot(film);
  const cutId = useSpot((at) => at.cut);
  useLayoutEffect(() => film.show(cutId), [cutId]);
  return <div data-testid="stage">{instead ?? over}{dock}</div>;
}
const show = (Room: typeof CutRoom) => render(<StoreProvider store={store}><OnStage /><Room projectId={PROJECT} /></StoreProvider>);
const stage = () => screen.getByTestId("stage");
/** The other one is on the picture, for when it fills the screen. */
const words = () => waitFor(() => within(document.querySelector<HTMLElement>(".review")!).getByRole("textbox", { name: "Write a note" }));
const lens = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });

const SCENES = [{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "Too many spoons.", advance: { type: "frames" as const, frames: 480 } }] }, { id: "s2", title: "Porch", beats: [{ id: "b2", line: "One knock.", advance: { type: "frames" as const, frames: 480 } }] }];

/** The first cut, as the studio has it once it is rendered. */
async function cut(more: Partial<DataOf<"cut">> = {}): Promise<string> {
  const { unmount } = render(<StoreProvider store={store}><OnStage /></StoreProvider>);
  const id = makeCut(store, film);
  unmount();
  if (!id) throw new Error("There is no cut.");
  await settled(store);
  if (Object.keys(more).length > 0) {
    await studio.write({ label: "Render", ops: [{ op: "patch", id, baseRev: store.get("cut", id)?.rev ?? 0, patch: more }] }, { type: "system", name: "Worker" });
    await waitFor(() => expect(store.get("cut", id)?.data).toMatchObject(more));
  }
  return id;
}

beforeEach(async () => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLElement.prototype.checkVisibility ??= () => true;
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  ({ store, studio } = await openFilm(SCENES));
  go(`/p/${PROJECT}/edit`);
  stopKeys = listenForKeys();
});
afterEach(() => {
  cleanup();
  stopKeys();
  store.close();
  go("/");
  vi.restoreAllMocks();
});

describe("Edit", () => {
  it("has four lenses on one cut, and Review keeps its own views in the address", async () => {
    const id = await cut();
    show(CutRoom);
    expect(within(screen.getByRole("radiogroup", { name: "Look, listen, read or review" })).getAllByRole("radio").map((one) => one.closest("label")?.textContent)).toEqual(["Picture", "Sound", "Captions", "Review"]);
    const review = lens("Review");
    for (const [name, view] of [["Sound", "sound"], ["Captions", "words"], ["Review", "review"]] as const) {
      await userEvent.click(lens(name));
      expect(here()).toMatchObject({ room: "edit", at: { view, cut: id } });
      // The control is the same one, so whoever goes through it with the arrow keys keeps the focus.
      expect(lens("Review")).toBe(review);
    }
    for (const view of ["compare", "log"]) {
      act(() => go(`/p/${PROJECT}/edit?view=${view}&cut=${id}`));
      expect(lens("Review").checked).toBe(true);
    }
    await userEvent.click(lens("Picture"));
    expect(here()).not.toHaveProperty("at.view");
  });

  it("has nothing left of what is Publish's: no versions, no framing and no export", async () => {
    await cut();
    show(CutRoom);
    await screen.findByRole("button", { name: /Split/ });
    expect(document.querySelector(".cut-versions, .export, .shorter")).toBeNull();
    expect(screen.queryByRole("button", { name: /Another shape or length|Export/ })).toBeNull();
  });

  it("puts only the lens he looks through on the picture", async () => {
    await cut();
    show(CutRoom);
    const noted = () => [...stage().querySelectorAll(".pointer, .composer-dock")].length;
    expect(noted()).toBe(0);
    await userEvent.click(lens("Review"));
    expect(noted()).toBe(2);
    await userEvent.click(lens("Sound"));
    expect(noted()).toBe(0);
  });

  it("makes a cut when he pressed Cut it, and only looks when he came by its name", async () => {
    const { unmount } = show(CutRoom);
    expect(await screen.findByRole("button", { name: "Cut it" })).toBeTruthy();
    unmount();
    go(`/p/${PROJECT}/edit?open=${CUT_IT}`);
    show(CutRoom);
    await waitFor(() => expect(store.list("cut", PROJECT)).toHaveLength(1));
    expect(here()).toMatchObject({ at: { cut: store.list("cut", PROJECT)[0]?.id } });
  });

  it("makes no second cut when he pressed Cut it and the first one has yet to reach this device", async () => {
    const id = await cut();
    store.close();
    const cold = await openCold(studio);
    ({ store } = cold);
    go(`/p/${PROJECT}/edit?open=${CUT_IT}`);
    show(CutRoom);
    // Its scenes are news from another device, so there would be something to cut.
    for (const each of ["s1", "b1"]) await studio.write({ label: "Work", ops: [{ op: "patch", id: each, baseRev: studio.entities.get(each)?.rev ?? 0, patch: { action: "Steam." } }] });
    await waitFor(() => expect(store.list("beat", PROJECT)).toHaveLength(1));
    expect(here()).toMatchObject({ at: { open: CUT_IT } });
    cold.arrive();
    await waitFor(() => expect(here()).not.toHaveProperty("at.open"));
    expect(store.list("cut", PROJECT).map((each) => each.id)).toEqual([id]);
  });

  it("offers Publish once the cut is approved", async () => {
    const id = await cut();
    show(CutRoom);
    expect(screen.queryByRole("link", { name: "Publish" })).toBeNull();
    act(() => void store.change("Approve", (tx) => tx.patch("cut", id, { status: "approved" })));
    expect((await screen.findByRole("link", { name: "Publish" })).getAttribute("href")).toContain(`/p/${PROJECT}/publish?`);
  });
});

describe("Edit's Review", () => {
  it("judges the live film before there is a cut", async () => {
    go(`/p/${PROJECT}/edit?view=review`);
    show(CutRoom);
    expect(await screen.findByText("Storyboard")).toBeTruthy();
    // It never picks a cut for him, and there is one place that says what he watches.
    expect(here()).not.toHaveProperty("at.cut");
    expect(document.querySelectorAll(".cut-name, .cutmenu")).toHaveLength(1);
    await userEvent.type(await words(), "Lose the spoons.{Enter}");
    expect(store.list("note", PROJECT).map(({ data }) => [data.body, data.target.cutId])).toEqual([["Lose the spoons.", undefined]]);
  });

  it("takes a note with N, and sends it", async () => {
    const id = await cut();
    go(`/p/${PROJECT}/edit?view=review&cut=${id}`);
    show(CutRoom);
    await words();
    await userEvent.keyboard("n");
    await userEvent.type(await words(), "Too loud{Enter}");
    expect(store.list("note", PROJECT).map(({ data }) => data)).toMatchObject([{ body: "Too loud", state: "draft", target: { cutId: id } }]);
    await userEvent.click(await screen.findByRole("button", { name: /^Send 1 note/ }));
    await waitFor(() => expect(store.list("note", PROJECT)[0]?.data.state).toBe("queued"));
  });

  it("compares two cuts with V, which listens to the mix in the other lenses", async () => {
    await cut();
    const id = await cut();
    go(`/p/${PROJECT}/edit?cut=${id}`);
    show(CutRoom);
    await screen.findByRole("button", { name: /Split/ });
    await userEvent.keyboard("v");
    expect(here()).toMatchObject({ at: { view: "sound" } });
    await userEvent.click(lens("Review"));
    (document.activeElement as HTMLElement | null)?.blur();
    // While it stands still, letters are the beginning of a note.
    act(() => film.player.play());
    await userEvent.keyboard("v");
    expect(here()).toMatchObject({ at: { view: "compare" } });
    await waitFor(() => expect(stage().querySelector(".alm-compare")).not.toBeNull());
    expect(screen.getByRole("button", { name: /^Compare with/ })).toBeTruthy();
    await userEvent.keyboard("v");
    expect(here()).toMatchObject({ at: { view: "review" } });
    expect(stage().querySelector(".alm-compare")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Every note so far" }));
    expect(here()).toMatchObject({ at: { view: "log" } });
  });

  it("asks the five critics, and screens it for the room", async () => {
    const id = await cut({ status: "ready", renderAssetId: "render" });
    go(`/p/${PROJECT}/edit?view=review&cut=${id}`);
    show(CutRoom);
    await waitFor(() => expect(document.querySelectorAll(".panel li")).toHaveLength(5));
    act(() => film.player.play());
    await userEvent.keyboard("{Shift>}f{/Shift}");
    await waitFor(() => expect(within(stage()).getByRole("region", { name: "Screening" })).toBeTruthy());
  });

  it("asks whether it sounds right, approves the cut with a premiere, and leads to Publish", async () => {
    const id = await cut({ status: "ready", renderAssetId: "render" });
    go(`/p/${PROJECT}/edit?view=review&cut=${id}`);
    show(CutRoom);
    await userEvent.click(await screen.findByRole("button", { name: /^Approve Cut 01/ }));
    await userEvent.click(screen.getByRole("button", { name: "It sounds right" }));
    expect(store.get("cut", id)?.data.status).toBe("approved");
    expect(document.querySelector(".premiere")).not.toBeNull();
    const [out, page] = ["Export it", "Make a page for guests"].map((name) => new URL(screen.getByRole<HTMLAnchorElement>("link", { name }).href));
    expect(out?.pathname).toBe(`/p/${PROJECT}/publish`);
    expect([page?.pathname, page?.searchParams.get("open"), page?.searchParams.get("cut")]).toEqual([`/p/${PROJECT}/publish`, GUEST_PAGE, id]);
  });
});

describe("Publish", () => {
  beforeEach(() => go(`/p/${PROJECT}/publish`));

  it("needs a cut first, and says where one is made", async () => {
    show(PublishRoom);
    const href = (await screen.findByRole("link", { name: "Cut it" })).getAttribute("href");
    expect(href).toBe(`/p/${PROJECT}/edit?open=${CUT_IT}`);
    act(() => void store.change("Empty it", (tx) => { for (const { id } of store.list("scene", PROJECT)) tx.delete(id); }));
    expect((await screen.findByRole("link", { name: "Write it" })).getAttribute("href")).toBe(`/p/${PROJECT}/script`);
  });

  it("makes another shape of the cut and leaves the approved one as it is", async () => {
    const id = await cut();
    act(() => void store.change("Approve", (tx) => tx.patch("cut", id, { status: "approved" })));
    show(PublishRoom);
    await userEvent.click(await screen.findByRole("button", { name: "Another shape or length" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^Make a 9:16.*TikTok/, hidden: true }));
    const made = store.list("cut", PROJECT).find(({ data }) => data.versionOf === id);
    expect(made?.data.format).toMatchObject({ width: 1080, height: 1920 });
    expect(here()).toMatchObject({ room: "publish", at: { cut: made?.id } });
    expect(store.get("cut", id)?.data).toMatchObject({ status: "approved", format: { width: 1920, height: 1080 } });
    expect(within(screen.getByRole("list", { name: "Versions of this film" })).getAllByRole("button").map((one) => one.textContent)).toEqual(["YouTube 16:9", "Shorts / TikTok / Reels 9:16"]);
  });

  it("lets him choose the scenes of a shorter one", async () => {
    await cut();
    show(PublishRoom);
    await userEvent.click(await screen.findByRole("button", { name: "Another shape or length" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Make a 30", hidden: true }));
    const scenes = await screen.findByRole("region", { name: "Scenes in this version" });
    expect(within(scenes).getAllByRole("checkbox")).toHaveLength(2);
  });

  it("frames a picture of another shape right on the stage", async () => {
    const id = await cut();
    const asset = { sha256: "tall", name: "Hall", mime: "image/png", bytes: 1, media: "image", width: 1080, height: 1920, rights: "cleared", origin: "import", silentOnly: false, workspace: "studio", tags: [], derived: {} };
    await studio.write({ label: "Bring", ops: [{ op: "create", kind: "asset", id: "tall", projectId: null, data: asset }] });
    await waitFor(() => expect(store.get("asset", "tall")).toBeTruthy());
    act(() => void store.change("Use it", (tx) => tx.patch("cut", id, { sections: [{ id: "one", type: "still", assetId: "tall", sceneId: "s1", frames: 480 }] })));
    show(PublishRoom);
    const window = await within(stage()).findByRole("slider", { name: "What stays in the frame" });
    expect(screen.getByText(/^Drag the picture to choose what stays in the frame/)).toBeTruthy();
    window.focus();
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(store.get("cut", id)?.data.sections[0]).toMatchObject({ focus: { x: 0.5, y: 0.52 } }));
    // Edit has the picture for other things.
    cleanup();
    go(`/p/${PROJECT}/edit?cut=${id}`);
    show(CutRoom);
    await screen.findByRole("button", { name: /Split/ });
    expect(within(stage()).queryByRole("slider")).toBeNull();
  });

  it("checks the rights before it makes the files, and makes a page for guests when Review asked for it", async () => {
    const id = await cut();
    act(() => void store.change("Approve", (tx) => tx.patch("cut", id, { status: "approved" })));
    const check = vi.spyOn(store.api, "checkExport").mockResolvedValue([{ kind: "asset", id: "x", message: "The song isn’t cleared." } as never]);
    const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
    const { unmount } = show(PublishRoom);
    await userEvent.click(await screen.findByRole("button", { name: /^Export/ }));
    await screen.findByText("Before everyone sees it");
    expect(start).not.toHaveBeenCalled();
    unmount();
    check.mockResolvedValue([]);
    go(`/p/${PROJECT}/publish?cut=${id}&open=${GUEST_PAGE}`);
    show(PublishRoom);
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start.mock.calls[0]?.[0]).toMatchObject({ type: "export", input: { cutId: id, audience: "public", presets: [expect.stringMatching(/^page/)] } });
    expect(here()).not.toHaveProperty("at.open");
  });

  it("lays the safe zone over the cut on the stage, in the cut's own shape and without touching the picture", async () => {
    const id = await cut();
    show(PublishRoom);
    const button = await screen.findByRole("button", { name: "9:16 safe zone" });
    const before = store.steps.length;
    const zone = () => stage().querySelector<HTMLElement>(".safe-zone");
    const side = () => zone()?.querySelector<HTMLElement>(".safe-zone-crop")?.style.left;
    const under = stage().firstElementChild;
    expect([zone(), button.getAttribute("aria-pressed")]).toEqual([null, "false"]);
    await userEvent.click(button);
    expect([zone()?.style.pointerEvents, side(), zone()?.querySelectorAll(".safe-zone-mask").length]).toEqual(["none", "34.18%", 2]);
    // The project stays wide. Only this cut is something else.
    const shapeIt = (width: number, height: number) => act(() => void store.change("Shape", (tx) => tx.patch("cut", id, { format: { width, height, fps: 24 } })));
    shapeIt(1080, 1920);
    expect([side(), zone()?.querySelectorAll(".safe-zone-mask").length]).toEqual(["0%", 0]);
    shapeIt(1080, 1080);
    expect(side()).toBe("21.88%");
    expect(store.steps).toHaveLength(before + 2);
    act(() => commandsNow().find((each) => each.id === "safe-zone")?.run());
    expect(zone()).toBeNull();
    expect(stage().firstElementChild).toBe(under);
  });

  describe("Shorts", () => {
    const panel = () => within(screen.getByRole("region", { name: "Shorts and clips" }));
    const shorts = () => store.list("cut", PROJECT).filter(({ data }) => data.clip);

    it("takes one from the frames he marks, and leaves the approved film as it is", async () => {
      const id = await cut();
      act(() => void store.change("Approve", (tx) => tx.patch("cut", id, { status: "approved" })));
      const before = store.get("cut", id);
      show(PublishRoom);
      await screen.findByRole("region", { name: "Shorts and clips" });
      expect(panel().getByRole<HTMLButtonElement>("button", { name: "Create 9:16 Short" }).disabled).toBe(true);
      act(() => film.player.seek(120));
      await userEvent.click(panel().getByRole("button", { name: "Set start" }));
      act(() => film.player.seek(599));
      await userEvent.click(panel().getByRole("button", { name: "Set end" }));
      expect(panel().getAllByRole("link").map((one) => one.textContent)).toEqual(["0:05:00", "0:24:23"]);
      expect(panel().getByText("20.0s")).toBeTruthy();
      await userEvent.click(panel().getByRole("button", { name: "Create 9:16 Short" }));
      expect(shorts().map(({ data }) => data)).toMatchObject([{ name: "Short 1, Kitchen to Porch", clip: { fromFrame: 120, toFrame: 600 }, parentId: id, versionOf: id, status: "draft", format: { width: 1080, height: 1920 } }]);
      expect(here()).toMatchObject({ room: "publish", at: { cut: shorts()[0]?.id } });
      expect(store.get("cut", id)?.data).toEqual(before?.data);
      // On the Short there is nothing to take from it, and the film is one press away.
      expect(panel().queryByRole("button", { name: "Set start" })).toBeNull();
      expect(panel().getByRole("button", { name: /^Short 1/ }).getAttribute("aria-pressed")).toBe("true");
      expect(screen.queryByRole("region", { name: "Scenes in this version" })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "YouTube 16:9" }));
      expect(here()).toMatchObject({ at: { cut: id } });
      // One step made it, so one undo takes it away.
      await act(() => store.undo());
      await waitFor(() => expect(shorts()).toEqual([]));
    });

    it("takes a scene, or several with Shift, and suggests parts without making anything", async () => {
      const id = await cut();
      show(PublishRoom);
      const scenes = within(await screen.findByRole("list", { name: "Scenes to take" }));
      const taken = () => scenes.getAllByRole("button").map((one) => one.getAttribute("aria-pressed"));
      await userEvent.click(scenes.getByRole("button", { name: "Porch" }));
      expect([taken(), film.player.frame]).toEqual([["false", "true"], 480]);
      const user = userEvent.setup();
      await user.keyboard("{Shift>}");
      await user.click(scenes.getByRole("button", { name: "Kitchen" }));
      await user.keyboard("{/Shift}");
      expect(taken()).toEqual(["true", "true"]);
      await userEvent.click(panel().getByRole("button", { name: "Suggest 3 Shorts" }));
      const suggested = within(screen.getByRole("list", { name: "Suggested Shorts" }));
      expect(suggested.getAllByRole("listitem").map((one) => one.querySelector("b")?.textContent)).toEqual(["Kitchen", "Porch"]);
      expect(shorts()).toEqual([]);
      await userEvent.click(suggested.getByRole("button", { name: "Make Short of Porch" }));
      expect(shorts()[0]?.data).toMatchObject({ name: "Short 1, Porch", clip: { fromFrame: 480, toFrame: 960 } });
      expect(store.get("cut", id)?.data.sections).toHaveLength(2);
    });
  });

  describe("several at once", () => {
    /** The film, its 9:16 and a Short of it. */
    async function three() {
      const id = await cut();
      act(() => void store.change("Approve", (tx) => tx.patch("cut", id, { status: "approved" })));
      const master = store.get("cut", id)!;
      const tall = makeVersion(store, master, { shape: "9:16" }, [master])!;
      const short = makeShort(store, master, { fromFrame: 0, toFrame: 240 })!;
      await settled(store);
      localStorage.setItem("alm.export", "null");
      go(`/p/${PROJECT}/publish?cut=${id}`);
      return { id, tall, short };
    }
    const problem = { code: "rights_blocked", kind: "asset", id: "x", message: "The song is blocked." };
    const names = () => within(screen.getByRole("region", { name: "Export several cuts" })).getAllByRole("checkbox").map((one) => [one.textContent, one.getAttribute("aria-checked")]);

    it("checks every cut before it makes anything, and gives each only what it allows", async () => {
      const { id, tall, short } = await three();
      const checked = new Set<string>();
      const check = vi.spyOn(store.api, "checkExport").mockImplementation(async (cutId) => (checked.add(cutId), cutId === short ? [problem] : []));
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      act(() => choose({ files: ["master", "page"], audience: "public", burn: false }));
      show(PublishRoom);
      await userEvent.click(await screen.findByRole("button", { name: "Several at once" }));
      expect(names()).toEqual([["Cut 0116:9", "true"], ["Cut 01, 9:169:16", "true"], ["Short 10:10", "true"]]);
      await userEvent.click(screen.getByRole("button", { name: /^Export all 3/ }));
      await screen.findByRole("region", { name: "Before everyone sees Short 1" });
      expect([...checked].toSorted()).toEqual([id, tall, short].toSorted());
      expect(start).not.toHaveBeenCalled();
      expect(screen.getByText("The song is blocked.")).toBeTruthy();

      // Only on his word do the others go without it, after they are checked once more.
      checked.clear();
      await userEvent.click(screen.getByRole("button", { name: "Export those 2" }));
      await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
      expect([...checked].toSorted()).toEqual([id, tall].toSorted());
      expect(start.mock.calls.map(([job]) => job.input)).toEqual([
        { cutId: id, rev: store.get("cut", id)?.rev, presets: ["master", "page@0"], audience: "public" },
        // A draft has no page for guests.
        { cutId: tall, rev: store.get("cut", tall)?.rev, presets: ["master"], audience: "public" },
      ]);
      expect(check.mock.calls.every(([, audience]) => audience === "public")).toBe(true);
    });

    it("goes on by itself once the rights are clear, and makes no master for private review", async () => {
      const { id, tall, short } = await three();
      const check = vi.spyOn(store.api, "checkExport").mockImplementation(async (_, audience) => (audience === "public" ? [problem] : []));
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      act(() => choose({ files: ["master", "page"], audience: "public", burn: false }));
      show(PublishRoom);
      await userEvent.click(await screen.findByRole("button", { name: "Several at once" }));
      await userEvent.keyboard("{Control>}e{/Control}");
      // The same answer is missing for all three, so it is one question.
      await screen.findByRole("region", { name: "Before everyone sees Cut 01, Cut 01, 9:16 and Short 1" });
      await userEvent.click(screen.getByRole("button", { name: "Not now" }));
      expect(names()).toHaveLength(3);
      await userEvent.click(screen.getByRole("button", { name: /^Export all 3/ }));
      await userEvent.click(await screen.findByRole("button", { name: "Make all for private review" }));
      await waitFor(() => expect(start).toHaveBeenCalledTimes(3));
      expect(start.mock.calls.map(([job]) => job.input)).toEqual([id, tall, short].map((cutId) => ({ cutId, rev: store.get("cut", cutId)?.rev, presets: ["review"], audience: "private" })));
      expect(check).toHaveBeenCalledWith(short, "private");
    });

    it("says how far each cut is, and puts all their files in one list with where they are from", async () => {
      const { id, tall, short } = await three();
      vi.spyOn(store.api, "checkExport").mockResolvedValue([]);
      const start = vi.spyOn(store.api, "createJob").mockImplementation(async ({ id: jobId, input, projectId }) => {
        if ("cutId" in input && input.cutId === tall) throw Object.assign(new Error("There is no room left for files."), { name: "RequestError" });
        await studio.write({ label: "Queue", ops: [{ op: "create", kind: "job", id: jobId, projectId, data: { type: "export", input, status: "queued", attempt: 0 } }] }, { type: "system", name: "Worker" });
        return [];
      });
      show(PublishRoom);
      await userEvent.click(await screen.findByRole("button", { name: "Several at once" }));
      await userEvent.click(screen.getByRole("button", { name: /^Export all 3/ }));
      await waitFor(() => expect(names().map(([words]) => words)).toEqual(["Cut 01Waiting", "Cut 01, 9:16Didn’t work", "Short 1Waiting"]));
      expect(screen.getByText("There is no room left for files.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Export/ })).toBeNull();
      const jobs = new Map(start.mock.calls.map(([job]) => ["cutId" in job.input ? job.input.cutId : "", job.id]));
      const file = (name: string) => ({ sha256: name, name, mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "render", silentOnly: false, workspace: "studio", tags: [], derived: {} });
      const work = (jobId = "", patch: Record<string, unknown>) => studio.write({ label: "Work", ops: [{ op: "patch", id: jobId, baseRev: studio.entities.get(jobId)?.rev ?? 0, patch }] }, { type: "system", name: "Worker" });
      await work(jobs.get(id), { status: "running", progress: { fraction: 0.42 } });
      await waitFor(() => expect(names()[0]?.[0]).toBe("Cut 0142%"));
      for (const [cutId, name] of [[id, "The Window, master.mp4"], [short, "The Window, Short 1, 9x16.mp4"]] as const) {
        await studio.write({ label: "Store", ops: [{ op: "create", kind: "asset", id: `file-${cutId}`, projectId: PROJECT, data: file(name) }] });
        await work(jobs.get(cutId), { status: "succeeded", result: { assetIds: [`file-${cutId}`] } });
      }
      const tray = within(await screen.findByRole("list", { name: "Finished files" }));
      await waitFor(() => expect(tray.getAllByRole("link", { name: /^Download/ }).map((one) => one.getAttribute("aria-label"))).toEqual(["Download Master of Cut 01", "Download 9:16 of Short 1"]));
      expect(tray.getAllByRole("button").map((one) => one.getAttribute("aria-label"))).toEqual(["Copy a link to Master of Cut 01", "Copy a link to 9:16 of Short 1"]);
      expect(names().map(([words]) => words)).toEqual(["Cut 01Done", "Cut 01, 9:16Didn’t work", "Short 1Done"]);
      // Alone, each cut still has its own files.
      await userEvent.click(screen.getByRole("button", { name: "Only the one on screen" }));
      expect(within(screen.getByRole("list", { name: "Finished files" })).getByRole("link", { name: "Download Master" })).toBeTruthy();
    });

    it("lets him choose which ones go", async () => {
      const { short } = await three();
      vi.spyOn(store.api, "checkExport").mockResolvedValue([]);
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      show(PublishRoom);
      await userEvent.click(await screen.findByRole("button", { name: "Several at once" }));
      await userEvent.click(screen.getByRole("button", { name: "Select none" }));
      expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Export 0 of 3/ }).disabled).toBe(true);
      await userEvent.click(screen.getByRole("checkbox", { name: "Short 1" }));
      await userEvent.click(screen.getByRole("button", { name: /^Export 1 of 3/ }));
      await waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(start.mock.calls[0]?.[0].input).toMatchObject({ cutId: short });
      expect(screen.getByRole("button", { name: "Select all" })).toBeTruthy();
    });

    const several = async () => userEvent.click(await screen.findByRole("button", { name: "Several at once" }));
    const exportThem = (name: RegExp = /^Export/) => screen.getByRole<HTMLButtonElement>("button", { name });
    const cutsIn = (start: { mock: { calls: Parameters<Store["api"]["createJob"]>[] } }) => start.mock.calls.map(([{ input }]) => ("cutId" in input ? input.cutId : ""));
    /** Answers that come when the test says so. */
    function held<T>() {
      const answers: ((value: T) => void)[] = [];
      return { answers, wait: () => new Promise<T>((resolve) => answers.push(resolve)) };
    }
    /** Time for whatever would still happen by itself. */
    const aWhile = () => act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    /** Something else about the cut, as another device would change it. */
    const rename = async (id: string, name: string) => {
      await act(() => studio.write({ label: "Name it", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: { name } }] }, { type: "owner", name: "Director" }));
      await waitFor(() => expect(store.get("cut", id)?.data.name).toBe(name));
    };

    it("asks again after he went to another film, and never starts that one by itself", async () => {
      const { id, tall, short } = await three();
      const other = await cut();
      let problems = [problem];
      const check = vi.spyOn(store.api, "checkExport").mockImplementation(async () => problems);
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      show(PublishRoom);
      await several();
      await userEvent.click(exportThem(/^Export all 3/));
      await screen.findByRole("region", { name: /^Before everyone sees/ });
      // The way back to one of the same film changes nothing about it.
      act(() => go(`/p/${PROJECT}/publish?cut=${short}`));
      expect(await screen.findByRole("region", { name: /^Before everyone sees/ })).toBeTruthy();
      check.mockClear();
      problems = [];
      act(() => go(`/p/${PROJECT}/publish?cut=${other}`));
      await waitFor(() => expect(names()).toHaveLength(1));
      await aWhile();
      expect([check.mock.calls, start.mock.calls]).toEqual([[], []]);
      // There is only one here, and nothing of it is a batch.
      expect(exportThem().textContent).not.toContain("all");
      act(() => go(`/p/${PROJECT}/publish?cut=${id}`));
      await waitFor(() => expect(names()).toHaveLength(3));
      await aWhile();
      expect(start).not.toHaveBeenCalled();
      await userEvent.click(exportThem(/^Export all 3/));
      await waitFor(() => expect(cutsIn(start)).toEqual([id, tall, short]));
    });

    it("keeps the files of the last time when the only cut he chose is undone", async () => {
      const { short } = await three();
      let problems: (typeof problem)[] = [];
      vi.spyOn(store.api, "checkExport").mockImplementation(async () => problems);
      const start = vi.spyOn(store.api, "createJob").mockImplementation(async ({ id, input, projectId }) => {
        await studio.write({ label: "Make", ops: [
          { op: "create", kind: "asset", id: "file", projectId, data: { sha256: "f", name: "The Window, master.mp4", mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "render", silentOnly: false, workspace: "studio", tags: [], derived: {} } },
          { op: "create", kind: "job", id, projectId, data: { type: "export", input, status: "succeeded", attempt: 1, result: { assetIds: ["file"] } } },
        ] }, { type: "system", name: "Worker" });
        return [];
      });
      show(PublishRoom);
      await several();
      await userEvent.click(screen.getByRole("button", { name: "Select none" }));
      await userEvent.click(screen.getByRole("checkbox", { name: "Cut 01" }));
      await userEvent.click(exportThem(/^Export 1 of 3/));
      const files = () => screen.queryAllByRole("link", { name: "Download Master of Cut 01" });
      await waitFor(() => expect(files()).toHaveLength(1));
      const kept = localStorage.getItem(`alm.batch.${PROJECT}`);

      await userEvent.click(screen.getByRole("checkbox", { name: "Cut 01" }));
      await userEvent.click(screen.getByRole("checkbox", { name: "Short 1" }));
      problems = [problem];
      await userEvent.click(exportThem(/^Export 1 of 3/));
      await screen.findByRole("region", { name: "Before everyone sees Short 1" });
      await act(() => store.undo());
      await waitFor(() => expect(store.get("cut", short)).toBeUndefined());
      await waitFor(() => expect(files()).toHaveLength(1));
      await aWhile();
      expect(files()).toHaveLength(1);
      expect(localStorage.getItem(`alm.batch.${PROJECT}`)).toBe(kept);
      expect(start).toHaveBeenCalledOnce();
    });

    it("takes the cuts he chose, in the version they go on in, and none that came later", async () => {
      const { id, tall, short } = await three();
      let problems = [problem];
      vi.spyOn(store.api, "checkExport").mockImplementation(async () => problems);
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      show(PublishRoom);
      await several();
      await userEvent.click(screen.getByRole("checkbox", { name: "Short 1" }));
      await userEvent.click(exportThem(/^Export 2 of 3/));
      await screen.findByRole("region", { name: "Before everyone sees Cut 01 and Cut 01, 9:16" });
      let late: string | null = null;
      act(() => void (late = makeShort(store, store.get("cut", id)!, { fromFrame: 240, toFrame: 480 })));
      let next = "";
      act(() => {
        const approved = store.get("cut", id)!;
        next = saveEdit(store, approved, "Turn the music down", { ...approved.data, mix: { ...approved.data.mix, duckDb: -20 } }).cutId;
        go(`/p/${PROJECT}/publish?cut=${next}`);
      });
      await settled(store);
      await screen.findByRole("region", { name: /^Before everyone sees Cut 04 and Cut 01, 9:16|^Before everyone sees Cut 05 and Cut 01, 9:16/ });
      problems = [];
      await rename(tall, "The tall one");
      await waitFor(() => expect(cutsIn(start)).toEqual([next, tall]));
      await aWhile();
      expect(cutsIn(start)).not.toContain(late);
      expect(cutsIn(start)).not.toContain(short);
    });

    it("is still checking when an answer comes that something has overtaken, and until the last file has started", async () => {
      const { id, tall, short } = await three();
      const checks = held<(typeof problem)[]>();
      const jobs = held<[]>();
      const check = vi.spyOn(store.api, "checkExport").mockImplementation(checks.wait);
      const start = vi.spyOn(store.api, "createJob").mockImplementation(jobs.wait);
      show(PublishRoom);
      await several();
      await userEvent.click(exportThem(/^Export all 3/));
      await waitFor(() => expect(check).toHaveBeenCalledTimes(3));
      await rename(short, "The best part");
      await waitFor(() => expect(check).toHaveBeenCalledTimes(6));
      const isHeld = () => {
        expect(exportThem(/^Export all 3/).disabled).toBe(true);
        expect(document.querySelector<HTMLButtonElement>(".export-choice")?.disabled).toBe(true);
      };
      act(() => checks.answers.slice(0, 3).forEach((answer) => answer([])));
      await aWhile();
      isHeld();
      expect(start).not.toHaveBeenCalled();
      await userEvent.keyboard("{Control>}e{/Control}");
      expect(check).toHaveBeenCalledTimes(6);
      act(() => checks.answers.slice(3).forEach((answer) => answer([])));
      for (const count of [1, 2, 3]) {
        await waitFor(() => expect(start).toHaveBeenCalledTimes(count));
        await userEvent.keyboard("{Control>}e{/Control}");
        isHeld();
        act(() => jobs.answers[count - 1]?.([]));
      }
      await waitFor(() => expect(exportThem(/^Export all 3/).disabled).toBe(false));
      expect(cutsIn(start)).toEqual([id, tall, short]);
      expect(check).toHaveBeenCalledTimes(6);
    });

    it("starts nothing when he asks for something else while it is checking", async () => {
      await three();
      const checks = held<(typeof problem)[]>();
      vi.spyOn(store.api, "checkExport").mockImplementation(checks.wait);
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      for (const other of [{ audience: "private" }, { files: ["captions"] }, { burn: true }] as const) {
        act(() => choose({ files: ["master"], audience: "public", burn: false }));
        const { unmount } = show(PublishRoom);
        await several();
        await userEvent.click(exportThem(/^Export all 3/));
        await waitFor(() => expect(checks.answers).toHaveLength(3));
        act(() => choose(other));
        act(() => checks.answers.splice(0).forEach((answer) => answer([])));
        await aWhile();
        expect(start).not.toHaveBeenCalled();
        // He can press it again for what he wants now.
        expect(exportThem(/^Export all 3/).disabled).toBe(false);
        unmount();
      }
    });

    it("sends each cut as it was checked, and checks again what changes before its turn", async () => {
      const { id, tall, short } = await three();
      const revOf = (cutId: string) => store.get("cut", cutId)?.rev;
      let problems: Record<string, (typeof problem)[]> = {};
      const check = vi.spyOn(store.api, "checkExport").mockImplementation(async (cutId) => problems[cutId] ?? []);
      const jobs = held<[]>();
      const start = vi.spyOn(store.api, "createJob").mockImplementation(jobs.wait);
      act(() => choose({ files: ["master"], audience: "public", burn: false }));
      show(PublishRoom);
      await several();
      await userEvent.click(exportThem(/^Export all 3/));
      await waitFor(() => expect(start).toHaveBeenCalledOnce());
      const old = revOf(tall);
      problems = { [tall]: [problem] };
      check.mockClear();
      await rename(tall, "Not checked yet");
      act(() => jobs.answers[0]?.([]));
      // The first is out. What changed isn't, and neither is the one after it.
      await screen.findByRole("region", { name: "Before everyone sees Not checked yet" });
      expect(new Set(check.mock.calls.map(([cutId]) => cutId))).toEqual(new Set([tall, short]));
      expect(cutsIn(start)).toEqual([id]);
      problems = {};
      await rename(tall, "Checked");
      await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
      act(() => jobs.answers[1]?.([]));
      await waitFor(() => expect(start).toHaveBeenCalledTimes(3));
      act(() => jobs.answers[2]?.([]));
      expect(revOf(tall)).toBeGreaterThan(old ?? 0);
      expect(start.mock.calls.map(([job]) => job.input)).toEqual([id, tall, short].map((cutId) => ({ cutId, rev: revOf(cutId), presets: ["master"], audience: "public" })));
      // All three are still one batch.
      expect(JSON.parse(localStorage.getItem(`alm.batch.${PROJECT}`) ?? "[]")).toEqual(start.mock.calls.map(([job]) => ({ cutId: "cutId" in job.input && job.input.cutId, jobId: job.id })));
    });

    it("has him open an approved cut to clear its own score, and never asks in a loop", async () => {
      const id = await cut();
      await studio.write({ label: "Score", ops: [
        { op: "create", kind: "asset", id: "song", projectId: PROJECT, data: { sha256: "s", name: "Slow boil.wav", mime: "audio/wav", bytes: 1, media: "audio", rights: "temp", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} } },
      ] });
      await waitFor(() => expect(store.get("asset", "song")).toBeTruthy());
      act(() => {
        const { mix } = store.get("cut", id)!.data;
        store.change("Score it", (tx) => tx.patch("cut", id, { mix: { ...mix, scores: [{ id: "a", name: "Slow boil", assetId: "song", rights: "temp" }], activeScoreId: "a" } }));
        store.change("Approve", (tx) => tx.patch("cut", id, { status: "approved" }));
      });
      let short = "";
      act(() => void (short = makeShort(store, store.get("cut", id)!, { fromFrame: 0, toFrame: 240 })!));
      await settled(store);
      const before = structuredClone(store.get("cut", id)?.data);
      // As the studio has it: the stricter of what the file says and what the score says.
      vi.spyOn(store.api, "checkExport").mockImplementation(async (cutId) => {
        const isClear = store.get("asset", "song")?.data.rights === "cleared" && store.get("cut", cutId)?.data.mix.scores.every(({ rights }) => rights === "cleared");
        return isClear ? [] : [{ code: "rights_temp", kind: "asset", id: "song", message: "Slow boil is temporary." }];
      });
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      go(`/p/${PROJECT}/publish?cut=${short}`);
      show(PublishRoom);
      await several();
      await userEvent.click(exportThem(/^Export all 2/));
      const film = () => within(screen.getByRole("region", { name: "Before everyone sees Cut 01" }));
      await screen.findByRole("region", { name: "Before everyone sees Cut 01" });
      expect(film().queryByRole("button", { name: "We may use it" })).toBeNull();
      expect(film().getByText(/^“Slow boil” isn’t cleared in Cut 01, which is approved/)).toBeTruthy();

      // The Short is a draft on the stage, so it takes his word as always.
      await userEvent.click(within(screen.getByRole("region", { name: "Before everyone sees Short 1" })).getByRole("button", { name: "We may use it" }));
      await waitFor(() => expect(screen.queryByRole("region", { name: "Before everyone sees Short 1" })).toBeNull());
      expect(store.get("cut", short)?.data.mix.scores[0]?.rights).toBe("cleared");
      expect(screen.queryByRole("button", { name: "We may use it" })).toBeNull();
      const note = store.get("asset", "song")?.data.rightsNote;

      await userEvent.click(film().getByRole("button", { name: "Open Cut 01" }));
      await userEvent.click(await screen.findByRole("button", { name: "We may use it" }));
      await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
      const [next] = cutsIn(start);
      expect(store.get("cut", next)?.data).toMatchObject({ parentId: id, status: "draft", mix: { scores: [{ rights: "cleared" }] } });
      expect(cutsIn(start)).toEqual([next, short]);
      expect(store.get("cut", id)?.data).toEqual(before);
      expect(note?.split("\n")).toHaveLength(1);
    });

    it("makes a page for guests of the approved cut alone, and nothing else of a draft", async () => {
      const { id, tall } = await three();
      const check = vi.spyOn(store.api, "checkExport").mockResolvedValue([]);
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      act(() => choose({ files: ["page"], audience: "public", burn: false }));
      show(PublishRoom);
      await several();
      await userEvent.click(screen.getByRole("checkbox", { name: "Short 1" }));
      expect(screen.getByRole("button", { name: "A page for guests of Cut 01 (1 draft skipped)" })).toBeTruthy();
      await userEvent.click(exportThem(/^Export 1 of 3/));
      await waitFor(() => expect(start).toHaveBeenCalled());
      await aWhile();
      expect(start.mock.calls.map(([job]) => job.input)).toEqual([{ cutId: id, rev: store.get("cut", id)?.rev, presets: ["page@0"], audience: "public" }]);
      expect(check).not.toHaveBeenCalledWith(tall, "public");
    });

    it("doesn’t turn a page for guests into something else when the approved cut goes on as a draft", async () => {
      const { id } = await three();
      vi.spyOn(store.api, "checkExport").mockResolvedValue([problem]);
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      act(() => choose({ files: ["page"], audience: "public", burn: false }));
      show(PublishRoom);
      await several();
      await userEvent.click(exportThem(/^Export 1 of 3/));
      await screen.findByRole("region", { name: "Before everyone sees Cut 01" });
      expect(screen.queryByRole("button", { name: "Make all for private review" })).toBeNull();
      act(() => {
        const approved = store.get("cut", id)!;
        go(`/p/${PROJECT}/publish?cut=${saveEdit(store, approved, "Turn the music down", { ...approved.data, mix: { ...approved.data.mix, duckDb: -20 } }).cutId}`);
      });
      await waitFor(() => expect(names()).toHaveLength(3));
      expect(store.notice?.text).toBe("Only an approved cut gets a page for guests.");
      expect(start).not.toHaveBeenCalled();
    });

    it("offers no cropped copy of a shape that an earlier edit of the film has", async () => {
      const { id } = await three();
      act(() => {
        const approved = store.get("cut", id)!;
        go(`/p/${PROJECT}/publish?cut=${saveEdit(store, approved, "Turn the music down", { ...approved.data, mix: { ...approved.data.mix, duckDb: -20 } }).cutId}`);
      });
      show(PublishRoom);
      await several();
      await userEvent.click(screen.getByRole("checkbox", { name: "Short 1" }));
      await userEvent.click(document.querySelector(".export-choice")!);
      const files = within(document.querySelector<HTMLElement>(".export-menu")!).getAllByRole("checkbox", { hidden: true }).map((one) => one.textContent);
      expect(files.some((file) => file?.includes("Square"))).toBe(true);
      expect(files.some((file) => file?.includes("TikTok"))).toBe(false);
    });

    it("says only Export when there is one cut left", async () => {
      const id = await cut();
      act(() => void makeShort(store, store.get("cut", id)!, { fromFrame: 0, toFrame: 240 }));
      await settled(store);
      go(`/p/${PROJECT}/publish?cut=${id}`);
      show(PublishRoom);
      await several();
      expect(exportThem(/^Export all 2/)).toBeTruthy();
      await act(() => store.undo());
      await waitFor(() => expect(names()).toHaveLength(1));
      expect(exportThem().querySelector("span")?.textContent).toBe("Export");
    });
  });

  describe("on a device that the film has yet to reach", () => {
    let arrive: () => void;
    let exported: () => unknown[];
    let ids: { target: string; other: string };
    const approve = (id: string) => studio.write({ label: "Approve", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: { status: "approved" } }] }, { type: "owner", name: "Director" });

    /** The other approved cut is news from another device, so it is here before the rest of the film. */
    async function openPage(wanted: (ids: { target: string; other: string }) => string): Promise<void> {
      ids = { target: await cut(), other: await cut() };
      await approve(ids.target);
      store.close();
      ({ store, arrive } = await openCold(studio));
      vi.spyOn(store.api, "checkExport").mockResolvedValue([]);
      const start = vi.spyOn(store.api, "createJob").mockResolvedValue([]);
      exported = () => start.mock.calls.flatMap(([job]) => (job.type === "export" && "cutId" in job.input ? [job.input.cutId] : []));
      go(`/p/${PROJECT}/publish?cut=${wanted(ids)}&open=${GUEST_PAGE}`);
      show(PublishRoom);
      await approve(ids.other);
      await screen.findByRole("button", { name: /^Export/ });
      expect(store.list("cut", PROJECT).map(({ id }) => id)).toEqual([ids.other]);
      expect(here()).toMatchObject({ at: { cut: wanted(ids), open: GUEST_PAGE } });
      expect(exported()).toEqual([]);
    }

    it("waits for the cut in the address, and makes the page of that one", async () => {
      await openPage(({ target }) => target);
      arrive();
      await waitFor(() => expect(exported()).toEqual([ids.target]));
      expect(here()).toMatchObject({ at: { cut: ids.target } });
      expect(here()).not.toHaveProperty("at.open");
    });

    it("makes no page of another cut when the one in the address is gone", async () => {
      await openPage(() => "gone");
      arrive();
      await waitFor(() => expect(here()).not.toHaveProperty("at.open"));
      await waitFor(() => expect(here()).toMatchObject({ at: { cut: expect.stringMatching(new RegExp(`${ids.target}|${ids.other}`)) } }));
      await settled(store);
      expect(exported()).toEqual([]);
    });
  });
});
