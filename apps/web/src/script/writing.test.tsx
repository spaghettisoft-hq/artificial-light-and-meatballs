import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Author, DataOf, Kind } from "../protocol";
import { go, here } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openCold, openFilm, PROJECT, type SceneSketch } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { startFromScript } from "../writers/start";
import WriteRoom from "./WriteRoom";

let store: Store;
let studio: FakeStudio;
const WORKER: Author = { type: "system", name: "Worker mini" };
const TWO: SceneSketch[] = [{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "Hot." }] }, { id: "s2", title: "Porch", action: "Night." }];

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  localStorage.clear();
  go(`/p/${PROJECT}/script`);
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
const show = () => render(<StoreProvider store={store}><WriteRoom projectId={PROJECT} /></StoreProvider>);
const button = (name: string) => screen.findByRole("button", { name });
const writers = () => [...document.querySelectorAll(".hold-seat")].map((seat) => `${seat.querySelector("h2")?.textContent}: ${seat.querySelector(".hold-far")?.firstChild?.textContent}`);
const steps = () => within(document.querySelector<HTMLElement>(".run-steps")!).getAllByRole("listitem").map((one) => [one.textContent, one.dataset.state]);

describe("the writers, in Script", () => {
  it("shows who writes from the moment he asks, even before the studio knows", async () => {
    await film([]);
    studio.isDown = true;
    show();
    await userEvent.click(await button("Start the writers"));
    expect(writers()).toEqual(["Claude: Waiting for a turn", "GPT: Waiting for a turn", "Gemini: Waiting for a turn"]);
    // Nobody has heard of it, so there is nothing to end but his own request.
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(await button("Start the writers")).toBeTruthy();
  });

  it("has a place for each writer he set, and the run that is going keeps its own", async () => {
    await film([]);
    store.settings.change({ writers: ["openai"] });
    show();
    expect(await screen.findByText(/^One writer, one script/)).toBeTruthy();
    await userEvent.click(await button("Start the writers"));
    expect(writers()).toEqual(["GPT: Waiting for a turn"]);
    await vi.waitFor(() => expect(store.list("job", PROJECT)).toHaveLength(1));
    // As the studio does it, the job has what was set when he asked.
    await patch(store.list("job", PROJECT)[0]!.id, { input: { ...store.list("job", PROJECT)[0]!.data.input, settings: { writers: ["openai"] } } });
    act(() => store.settings.change({ writers: ["anthropic", "openai", "google"] }));
    await vi.waitFor(() => expect(store.list("job", PROJECT)[0]?.data.input.settings).toBeTruthy());
    expect(writers()).toEqual(["GPT: Waiting for a turn"]);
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

  it("gives an idea full of dialogue to the writers, and makes scenes of it only when he says that it is the script", async () => {
    await film([], "A talk show.\n\nHost: How does it work?\nBruno: You press it.\nPercy: Then you talk.");
    show();
    await userEvent.click(await button("Start the writers"));
    await waitFor(() => expect(jobs("pitch")).toHaveLength(1));
    expect(jobs("write")).toHaveLength(0);
    act(() => startFromScript(store, PROJECT));
    await waitFor(() => expect(steps()).toEqual([["Breaking it into scenes", "now"], ["Drawings", "next"]]));
    await waitFor(() => expect(jobs("write")[0]?.data.input).toMatchObject({ from: "idea" }));
    expect(jobs("pitch")).toHaveLength(1);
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
    await userEvent.click(await button("Start the writers"));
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

  it("lets him stop his own script on its way to scenes, go on with it, or write it himself", async () => {
    const idea = `A talk show. ${"It goes on. ".repeat(30)}`;
    await film([], idea);
    await job("j1", { type: "write", status: "running", input: { from: "idea" } });
    vi.spyOn(store.api, "stopRun").mockImplementation(async () => {
      await patch("j1", { status: "cancelled" });
      return [];
    });
    show();
    await userEvent.click(await button("Stop"));
    await screen.findByText("Stopped.");
    expect(document.querySelector(".writing-his")?.textContent).toBe(idea);
    expect(await button("Write it myself")).toBeTruthy();
    await userEvent.click(await button("Go on"));
    await waitFor(() => expect(jobs("write")).toHaveLength(2));
    expect(jobs("write")[1]?.data.input).toEqual({ from: "idea", run: expect.any(String) });
  });

  it("stay in front of him, with their drafts one press away and one press back", async () => {
    await film([]);
    await draft("draft-1", "The Hum", { status: "writing", lines: [{ id: "l1", speaker: "Dave", text: "It hums.", kept: false }] });
    await job("j1", { type: "pitch", status: "running", input: { round: 1 } });
    // Such as the tab of a room he pressed while Edit showed its notes.
    go(`/p/${PROJECT}/script?view=review`);
    show();
    await waitFor(() => expect(writers()[0]).toContain("Claude: Writing"));
    await userEvent.click(await button("See the drafts"));
    expect(here()).toMatchObject({ room: "script", at: { view: "pitches" } });
    expect(document.querySelector(".hold")).toBeNull();
    await userEvent.click(await button("Back to the writers"));
    expect(here()).toMatchObject({ room: "script" });
    expect(writers()[0]).toContain("Claude: Writing");
  });

  it("wait for a script that has yet to reach this device, however long the idea is", async () => {
    await film(TWO, "It goes on. ".repeat(40));
    await draft("draft-1", "The Hum");
    store.close();
    const cold = await openCold(studio);
    ({ store } = cold);
    go(`/p/${PROJECT}/script?scene=s1&f=14`);
    show();
    await waitFor(() => expect(document.querySelector(".page-of-script")).not.toBeNull());
    expect(document.querySelector(".film-idea, .pitches, .blank-page")).toBeNull();
    expect(here()).toMatchObject({ at: { scene: "s1", f: 14 } });
    cold.arrive();
    expect(await screen.findByText("Hot.")).toBeTruthy();
    expect(here()).toMatchObject({ room: "script", at: { scene: "s1", f: 14 } });
    expect(here()).not.toHaveProperty("at.view");
  });

  it("still open a long idea that nobody has begun on, once it is sure that nobody has", async () => {
    await film([], "It goes on. ".repeat(40));
    show();
    await waitFor(() => expect(here()).toMatchObject({ at: { view: "idea" } }));
  });

  it.each([
    ["the writers", "pitch", { round: 1 }, "Back to the writers", undefined],
    ["the editor", "write", { from: "drafts", round: 1 }, "Back to the writers", undefined],
    ["his own script", "write", { from: "idea" }, "Back to the writers", undefined],
    ["a round of pitches", "pitch", { round: 1, run: undefined }, "Back to the pitches", "pitches"],
  ])("let him write it himself during %s, and start nothing beside it", async (_, type, input, back, view) => {
    // It is a script by itself, so there are three ways to begin with it.
    const idea = "Host: How does it work?\nBruno: You press it.\nPercy: Then you talk.";
    await film([], idea);
    await job("j1", { type, status: "running", input });
    go(`/p/${PROJECT}/script?view=pitches`);
    show();
    await userEvent.click(await button("Write it myself"));
    expect(await screen.findByRole("textbox", { name: "First line" })).toBeTruthy();
    expect(document.querySelector(".writing-up, .hold")).toBeNull();
    expect(screen.queryByRole("button", { name: /Start the writers|Use it as the script|takes? on it/ })).toBeNull();
    await userEvent.click(await button(back));
    expect(here()).toEqual({ kind: "project", id: PROJECT, room: "script", at: view ? { view } : {} });
    expect(document.querySelector(".blank-page")).toBeNull();
    expect(jobs(type)).toHaveLength(1);
    // Once it is over, he may start them again.
    act(() => go(`/p/${PROJECT}/script?view=blank`));
    await patch("j1", { status: "failed", error: "It broke." });
    expect(await button("Start the writers")).toBeTruthy();
  });

  it("offer no second script on the page of pitches while one is being made", async () => {
    await film([], "Host: How does it work?\nBruno: You press it.\nPercy: Then you talk.");
    await job("j1", { type: "write", status: "running", input: { from: "idea" } });
    go(`/p/${PROJECT}/script?view=pitches`);
    show();
    await button("Back to the writers");
    expect(screen.queryByRole("button", { name: /Start the writers|Use it as the script/ })).toBeNull();
  });

  it("leave him with the script, which has one way on, and none while a new one is written", async () => {
    await film(TWO);
    show();
    const on = await screen.findByRole("link", { name: "Move to Rough Cut" });
    expect(on.className).toContain("button-primary");
    expect(on.getAttribute("href")).toBe(`/p/${PROJECT}/rough-cut`);
    await job("j1", { type: "write", status: "running", input: { pitchId: "p" } });
    await screen.findByText("Writing a new script");
    expect(screen.queryByRole("link", { name: "Move to Rough Cut" })).toBeNull();
  });
});
