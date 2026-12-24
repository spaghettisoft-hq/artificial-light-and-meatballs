import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Author, type DataOf, type Kind, newId } from "../protocol";
import { watchBoard } from "../production/watch";
import { go, here } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, type SceneSketch } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { startFromScript } from "../writers/start";
import BoardRoom from "./BoardRoom";

let store: Store;
let studio: FakeStudio;
const WORKER: Author = { type: "system", name: "Worker mini" };
const TWO: SceneSketch[] = [{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "Hot." }] }, { id: "s2", title: "Porch", action: "Night." }];

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  localStorage.clear();
  go(`/p/${PROJECT}/board`);
});
afterEach(() => {
  cleanup();
  store.close();
  vi.restoreAllMocks();
});

async function create<K extends Kind>(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await studio.write({ label: "Work", ops: [{ op: "create", kind, id, projectId, data }] }, WORKER);
  await vi.waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const patch = (id: string, fields: Record<string, unknown>) => studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: fields }] }, WORKER);
type Job = Partial<DataOf<"job">> & { type: string };
const job = (id: string, { type, input, ...more }: Job, run = "run-1") => create("job", id, { type, input: { run, ...input }, status: "succeeded", attempt: 1, ...more });
const draft = (id: string, title: string, more: Partial<DataOf<"pitch">> = {}) => create("pitch", id, { round: 1, writer: { vendor: "anthropic", model: "m" }, title, premise: "", lines: [], why: "", status: "ready", ...more });
const jobs = (type: string) => [...studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === type ? [one] : []));

/** A film with these scenes, each with its shot, and an idea. */
async function film(scenes: SceneSketch[], idea = "A lamp that hums.", drawn = 0, more: Record<string, unknown> = {}): Promise<void> {
  ({ store, studio } = await openFilm(scenes));
  await patch(PROJECT, { idea, ...more });
  await vi.waitFor(() => expect(store.get("project", PROJECT)?.data.idea).toBe(idea));
  for (const [index, { id }] of scenes.entries()) {
    await create("shot", `shot-${id}`, { sceneId: id, order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
    if (index >= drawn) continue;
    await create("asset", `picture-${id}`, { sha256: `picture-${id}`, name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} }, null);
    await patch(id, { frameAssetId: `picture-${id}` });
    await vi.waitFor(() => expect(store.get("scene", id)?.data.frameAssetId).toBeTruthy());
  }
}
const show = () => render(<StoreProvider store={store}><BoardRoom projectId={PROJECT} /></StoreProvider>);
const button = (name: string) => screen.findByRole("button", { name });
const writers = () => [...document.querySelectorAll(".hold-seat")].map((seat) => `${seat.querySelector("h2")?.textContent}: ${seat.querySelector(".hold-far")?.firstChild?.textContent}`);
const steps = () => within(document.querySelector<HTMLElement>(".run-steps")!).getAllByRole("listitem").map((one) => [one.textContent, one.dataset.state]);

describe("a wall that fills itself", () => {
  it("shows who writes from the moment he asks, even before the studio knows", async () => {
    await film([]);
    studio.isDown = true;
    show();
    await userEvent.click(await button("Start"));
    expect(writers()).toEqual(["Claude: Waiting for a turn", "GPT: Waiting for a turn", "Gemini: Waiting for a turn"]);
    // Nobody has heard of it, so there is nothing to end but his own request.
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(await button("Start")).toBeTruthy();
  });

  it("has a place for each writer he set, and the run that is going keeps its own", async () => {
    await film([]);
    store.settings.change({ writers: ["openai"] });
    show();
    expect(await screen.findByText(/^One writer, one script/)).toBeTruthy();
    await userEvent.click(await button("Start"));
    expect(writers()).toEqual(["GPT: Waiting for a turn"]);
    await vi.waitFor(() => expect(store.list("job", PROJECT)).toHaveLength(1));
    // As the studio does it, the job has what was set when he asked.
    await patch(store.list("job", PROJECT)[0]!.id, { input: { ...store.list("job", PROJECT)[0]!.data.input, settings: { writers: ["openai"] } } });
    act(() => store.settings.change({ writers: ["anthropic", "openai", "google"] }));
    await vi.waitFor(() => expect(store.list("job", PROJECT)[0]?.data.input.settings).toBeTruthy());
    expect(writers()).toEqual(["GPT: Waiting for a turn"]);
  });

  it("has his idea on top, and lets him change it", async () => {
    await film([]);
    show();
    const idea = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "The idea" });
    await userEvent.type(idea, " Loudly.");
    expect(store.get("project", PROJECT)?.data.idea).toBe("A lamp that hums. Loudly.");
  });

  it("keeps what they wrote to read while it becomes one script, and says what happens to it", async () => {
    await film([]);
    await draft("draft-1", "The Hum", { lines: [{ id: "l1", speaker: "Dave", text: "It hums.", kept: false }] });
    await draft("draft-2", "", { status: "failed", why: "Codex has used up its subscription for now.", writer: { vendor: "openai", model: "m" } });
    await job("j1", { type: "pitch", input: { round: 1 } });
    await job("j2", { type: "write", status: "running", input: { from: "drafts", round: 1 }, progress: { message: "The other writers are reading it" } });
    show();
    await waitFor(() => expect(writers()).toEqual(["Claude: Done, 1 line", "GPT: Can’t write"]));
    expect(screen.getByText("It hums.")).toBeTruthy();
    expect(screen.getByText("Codex has used up its subscription for now.")).toBeTruthy();
    expect(document.querySelector(".hold-editor")?.textContent).toMatch(/^The other writers are reading it(\d:\d\d)?$/);
  });

  it("says nothing about cutting once the scenes hang there, while the job still starts the drawings", async () => {
    const write = newId();
    await film([]);
    await job(write, { type: "write", status: "running", input: { from: "drafts", round: 1 }, progress: { message: "Cutting it into scenes" } });
    await create("scene", `${write.slice(0, 13)}-7abc-8abc-0123456789ab`, { order: "a0", title: "Soup", status: "open", action: "", sound: "" });
    show();
    await waitFor(() => expect(document.querySelector(".board-end")).not.toBeNull());
    expect(document.querySelector(".board-end")?.textContent).not.toContain("Cutting it into scenes");
  });

  it("gives an idea full of dialogue to the writers, and makes scenes of it only when he says that it is the script", async () => {
    await film([], "A talk show.\n\nHost: How does it work?\nBruno: You press it.\nPercy: Then you talk.");
    show();
    await userEvent.click(await button("Start"));
    await waitFor(() => expect(jobs("pitch")).toHaveLength(1));
    expect(jobs("write")).toHaveLength(0);
    act(() => startFromScript(store, PROJECT));
    await waitFor(() => expect(steps()).toEqual([["Breaking it into scenes", "now"], ["Drawings", "next"]]));
    await waitFor(() => expect(jobs("write")[0]?.data.input).toMatchObject({ from: "idea" }));
    expect(jobs("pitch")).toHaveLength(1);
  });

  it("counts the drawings, stops on one press and goes on as a new run", async () => {
    await film(TWO);
    await job("j1", { type: "write", input: { from: "drafts", round: 1 } });
    await job("j2", { type: "draw", status: "running", input: { shotId: "shot-s1", takeId: "t1" } });
    const stop = vi.spyOn(store.api, "stopRun").mockImplementation(async () => {
      await patch("j2", { status: "cancelled" });
      return [];
    });
    show();
    await screen.findByText("Drawing 1 of 2");
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledWith("run-1");
    await screen.findByText("Stopped. 2 scenes have no picture yet.");
    await userEvent.click(screen.getByRole("button", { name: "Go on" }));
    await waitFor(() => expect(jobs("draw")).toHaveLength(3));
    const runs = jobs("draw").slice(1).map(({ data }) => data.input.run);
    expect(new Set(runs).size).toBe(1);
    expect(runs[0]).not.toBe("run-1");
  });

  it("says what it waits for, and shows a price only when he presses", async () => {
    await film(TWO, "A lamp.", 1);
    const why = "Drawing waits until Saturday 3:00 PM, so your other agents have room.";
    await job("j1", { type: "draw", status: "queued", notBefore: "2999-01-01T00:00:00Z", progress: { message: why }, input: { shotId: "shot-s2", takeId: "t1" } });
    const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
    const stop = vi.spyOn(store.api, "stopRun").mockImplementation(async () => {
      await patch("j1", { status: "cancelled" });
      await vi.waitFor(() => expect(store.get("job", "j1")?.data.status).toBe("cancelled"));
      return [];
    });
    show();
    await screen.findByText(`${why} 1 scene is left.`);
    expect(quote).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Draw them with credits" }));
    // The free one ends first, so nothing is drawn twice.
    await waitFor(() => expect(quote).toHaveBeenCalledTimes(1));
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(quote.mock.invocationCallOrder[0]!);
  });

  it("offers no credits for a scene that waits for somebody new", async () => {
    await film(TWO);
    await create("character", "dana", { name: "Dana", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", stage: "mockup", role: "main" }, null);
    await patch(PROJECT, { casting: [{ role: "Dana", characterId: "dana" }] });
    await patch("shot-s1", { characterIds: ["dana"] });
    const why = "Drawing waits until Saturday 3:00 PM.";
    await job("j1", { type: "draw", status: "queued", notBefore: "2999-01-01T00:00:00Z", progress: { message: why }, input: { shotId: "shot-s2", takeId: "t1" } });
    const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
    vi.spyOn(store.api, "stopRun").mockImplementation(async () => {
      await patch("j1", { status: "cancelled" });
      await vi.waitFor(() => expect(store.get("job", "j1")?.data.status).toBe("cancelled"));
      return [];
    });
    show();
    await screen.findByText(`${why} 1 scene is left.`);
    await userEvent.click(screen.getByRole("button", { name: "Draw them with credits" }));
    await waitFor(() => expect(quote).toHaveBeenCalledTimes(1));
    const asked = JSON.stringify(quote.mock.calls[0]);
    expect([asked.includes("shot-s2"), asked.includes("shot-s1")]).toEqual([true, false]);
  });

  it("offers to watch it once, and the drafts stay one press away", async () => {
    await film(TWO, "A lamp.", 2);
    await draft("draft-1", "The Hum");
    await job("j1", { type: "pitch" });
    await job("j2", { type: "write", input: { from: "drafts", round: 1 } });
    await job("j3", { type: "draw", input: { shotId: "shot-s2", takeId: "t1" } });
    const { unmount } = show();
    expect((await screen.findByRole("link", { name: "1 draft" })).getAttribute("href")).toContain("view=pitches");
    await userEvent.click(await button("Watch it"));
    expect(here()).toMatchObject({ room: "board", at: { scene: "s1", open: "scene" } });
    unmount();
    go(`/p/${PROJECT}/board`);
    show();
    await screen.findByRole("article", { name: "Kitchen" });
    expect(screen.queryByRole("button", { name: "Watch it" })).toBeNull();
  });

  it("doesn't offer it again when he watched it from Home", async () => {
    await film(TWO, "A lamp.", 2);
    await job("j1", { type: "draw", input: { shotId: "shot-s2", takeId: "t1" } }, "run-9");
    act(() => watchBoard(store, PROJECT));
    go(`/p/${PROJECT}/board`);
    show();
    await screen.findByRole("article", { name: "Kitchen" });
    expect(screen.queryByRole("button", { name: "Watch it" })).toBeNull();
  });

  it("goes on with the script when only that is missing, and says what went wrong", async () => {
    await film([]);
    await draft("draft-1", "The Hum");
    await job("j1", { type: "pitch" });
    await job("j2", { type: "write", status: "failed", error: "Claude has used up its subscription for now.", input: { from: "drafts", round: 1 } });
    show();
    await screen.findByText("Claude has used up its subscription for now.");
    await userEvent.click(await button("Try again"));
    await waitFor(() => expect(jobs("write")).toHaveLength(2));
    expect(jobs("write")[1]?.data.input).toEqual({ from: "drafts", round: 1, run: expect.any(String) });
  });

  it("stops only after a request that is under way has arrived, so nothing starts behind his back", async () => {
    await film([]);
    const order: string[] = [];
    let arrive = () => {};
    vi.spyOn(store.api, "createJob").mockImplementation(async () => {
      await new Promise<void>((resolve) => (arrive = resolve));
      order.push("job");
      return [];
    });
    vi.spyOn(store.api, "stopRun").mockImplementation(async () => {
      order.push("stop");
      return [];
    });
    show();
    await userEvent.click(await button("Start"));
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(order).toEqual([]);
    arrive();
    await waitFor(() => expect(order).toEqual(["job", "stop"]));
  });

  it("tries his own script again, and not the drafts from before it", async () => {
    await film([], "A talk show.");
    await draft("draft-1", "The Hum");
    await job("01a29000-0000-j1", { type: "pitch" }, "run-0");
    await job("01a29000-0001-j2", { type: "write", status: "failed", error: "Claude stopped before it finished.", input: { from: "idea" } });
    show();
    await userEvent.click(await button("Try again"));
    await waitFor(() => expect(jobs("write")).toHaveLength(2));
    expect(jobs("write")[1]?.data.input).toEqual({ from: "idea", run: expect.any(String) });
  });

  it("draws around somebody he blocked", async () => {
    await film([{ id: "s1", title: "Kitchen", beats: [{ id: "b1", speaker: "Zed", line: "Hot." }] }, { id: "s2", title: "Porch", action: "Night." }, { id: "s3", title: "Street", action: "Rain." }]);
    await create("character", "zed", { name: "Zed", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "blocked" });
    await patch("shot-s1", { beatIds: ["b1"] });
    show();
    await userEvent.click(await button("Draw all 3"));
    await waitFor(() => expect(jobs("draw").map(({ data }) => data.input.shotId)).toEqual(["shot-s2", "shot-s3"]));
  });
});
