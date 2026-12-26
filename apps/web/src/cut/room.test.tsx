import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataOf } from "../protocol";
import { type ProjectFilm, useProjectFilm } from "../player";
import { useStageSlot } from "../player/project/stage-slot";
import PublishRoom from "../publish/PublishRoom";
import { listenForKeys } from "../shell/commands";
import { CUT_IT } from "../shell/NextRoom";
import { go, here, useSpot } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openCold, openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { makeCut } from "./actions";
import CutRoom from "./CutRoom";
import { GUEST_PAGE } from "./export/choices";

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

  it("asks the six critics, and screens it for the room", async () => {
    const id = await cut({ status: "ready", renderAssetId: "render" });
    go(`/p/${PROJECT}/edit?view=review&cut=${id}`);
    show(CutRoom);
    await waitFor(() => expect(document.querySelectorAll(".panel li")).toHaveLength(6));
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
    await userEvent.click(screen.getByRole("menuitem", { name: "Make a 9:16", hidden: true }));
    const made = store.list("cut", PROJECT).find(({ data }) => data.versionOf === id);
    expect(made?.data.format).toMatchObject({ width: 1080, height: 1920 });
    expect(here()).toMatchObject({ room: "publish", at: { cut: made?.id } });
    expect(store.get("cut", id)?.data).toMatchObject({ status: "approved", format: { width: 1920, height: 1080 } });
    expect(within(screen.getByRole("list", { name: "Versions of this film" })).getAllByRole("button").map((one) => one.textContent)).toEqual(["16:9", "9:16"]);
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
