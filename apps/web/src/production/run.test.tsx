import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Home from "../home/Home";
import { needsOf } from "../home/needs";
import { Cover } from "../projects/Cover";
import { ProjectScreen } from "../project/ProjectScreen";
import type { Author, DataOf, Kind } from "../protocol";
import { go, here } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { stepsOf } from "./going";
import { drawWaiting } from "./draw-rest";
import { nextToDraw, waitsFor } from "./drawing";
import { lastRun, runNews } from "./run";

let store: Store;
let studio: FakeStudio;
let reload: () => Promise<Store>;
const WORKER: Author = { type: "system", name: "Worker mini" };

beforeEach(() => {
  // jsdom has no pictures, and a stage wants to see one before it shows it.
  HTMLImageElement.prototype.decode ??= () => Promise.resolve();
  localStorage.clear();
  go("/");
});
afterEach(() => {
  cleanup();
  store.close();
});

type Job = Partial<DataOf<"job">> & { type: string };
const picture = (sha256: string): DataOf<"asset"> => ({ sha256, name: sha256, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} });

async function create<K extends Kind>(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await studio.write({ label: "Work", ops: [{ op: "create", kind, id, projectId, data }] }, WORKER);
  await vi.waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
/** One step of a run. Its id sorts by when it was made. */
const job = (id: string, { type, input, ...more }: Job, run = "run-1") => create("job", id, { type, input: { run, ...input }, status: "succeeded", attempt: 1, ...more });
async function change(id: string, patch: Record<string, unknown>, author = WORKER): Promise<void> {
  await studio.write({ label: "Change", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch }] }, author);
  await vi.waitFor(() => expect(store.get("job", id)?.rev ?? store.get("scene", id)?.rev).toBe(studio.entities.get(id)?.rev));
}
/** A script of three scenes, two of which are for drawing, with a picture for as many as asked. */
async function board(drawn: number): Promise<void> {
  ({ store, studio, reload } = await openFilm([{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "Hot." }] }, { id: "s2", title: "Porch", action: "Night." }, { id: "card", title: "The end" }]));
  for (const [index, sceneId] of ["s1", "s2"].entries()) {
    await create("shot", `shot-${sceneId}`, { sceneId, order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
    if (index >= drawn) continue;
    await create("asset", `drawing-${sceneId}`, picture(`drawing-${sceneId}`), null);
    await change(sceneId, { frameAssetId: `drawing-${sceneId}` });
  }
}
const news = () => runNews(store, PROJECT)?.text;

describe("where a run is", () => {
  it("goes from the drafts to the script to the drawings, and is over when nothing of it goes on", async () => {
    ({ store, studio, reload } = await openFilm([]));
    expect(lastRun(store, PROJECT)).toBeUndefined();
    await job("1", { type: "pitch", status: "running" });
    expect(lastRun(store, PROJECT)).toMatchObject({ step: "drafts", state: "going" });
    // The third draft is still being written while the script begins.
    await job("2", { type: "write", status: "queued" });
    expect(lastRun(store, PROJECT)).toMatchObject({ step: "script", state: "going" });
    expect(news()).toBe("Writing");
    // A talk is done with its script.
    await create("scene", "s1", { order: "a0", title: "Hello", status: "open", action: "", sound: "" });
    for (const id of ["1", "2"]) await change(id, { status: "succeeded" });
    expect(news()).toBe("Ready to read");
  });

  it("counts only what is being drawn, and not the one that waits for the first", async () => {
    await board(0);
    await job("1", { type: "draw", input: { shotId: "shot-s1" }, status: "running", progress: { message: "Drawing the empty set first" } });
    await job("2", { type: "draw", input: { shotId: "shot-s2" }, status: "running", progress: { message: "Waiting for the drawing it follows" } });
    const words = () => stepsOf(store, PROJECT, lastRun(store, PROJECT)!).at(-1)?.text;
    expect(words()).toBe("Drawing 1 of 2");
    await change("2", { progress: { message: "Drawing" } });
    expect(words()).toBe("Drawing 1 and 2 of 2");
  });

  it("lets a scene with somebody new wait for his yes, and then goes on with as many as he set", async () => {
    await board(0);
    const dana: DataOf<"character"> = { name: "Dana", description: "Tall, gray braid.", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", stage: "mockup", role: "main" };
    await create("character", "dana", dana);
    await studio.write({ label: "Put her in", ops: [{ op: "patch", id: "shot-s1", baseRev: 1, patch: { characterIds: ["dana"] } }] }, WORKER);
    await vi.waitFor(() => expect(store.get("shot", "shot-s1")?.data.characterIds).toEqual(["dana"]));
    expect(waitsFor(store, store.get("shot", "shot-s1")!).map(({ id }) => id)).toEqual(["dana"]);
    expect(nextToDraw(store, PROJECT, "run-1")?.id).toBe("shot-s2");
    await job("1", { type: "write", result: { sceneIds: ["s1", "s2", "card"], shotIds: ["shot-s1", "shot-s2"] } });
    await change("s2", { frameAssetId: await (async () => { await create("asset", "porch", picture("porch"), null); return "porch"; })() });
    // Nothing went wrong and nothing is missing. It waits for him.
    await vi.waitFor(() => expect(lastRun(store, PROJECT)).toMatchObject({ state: "done", drawn: 1, of: 2, missing: 0, waits: 1 }));
    const asked = () => store.list("job", PROJECT).filter(({ data }) => data.type === "draw").map(({ data }) => data.input.shotId);
    drawWaiting(store, PROJECT);
    expect(asked()).toEqual([]);
    store.change("Go", (tx) => tx.patch("character", "dana", { stage: "approved" }));
    // Two at once, as when he says yes to two people before the studio has heard of the first.
    drawWaiting(store, PROJECT);
    drawWaiting(store, PROJECT);
    await vi.waitFor(() => expect(asked()).toEqual(["shot-s1"]));
    // Pressed again, or while others are drawing, it starts nothing twice.
    drawWaiting(store, PROJECT);
    expect(asked()).toEqual(["shot-s1"]);
  });

  it("is over when its storyboard is, however long the sketches of somebody new take", async () => {
    await board(2);
    await job("1", { type: "draw", input: { shotId: "shot-s2" } });
    await job("2", { type: "mockup", input: { characterId: "dana" }, status: "running", progress: { message: "Drawing" } });
    expect(lastRun(store, PROJECT)).toMatchObject({ step: "drawings", state: "done", drawn: 2, of: 2 });
  });

  it("counts the scenes that need a drawing, whoever gave them one", async () => {
    await board(1);
    await job("1", { type: "write" });
    await job("2", { type: "draw", input: { shotId: "shot-s2" }, status: "running", progress: { message: "Drawing" } });
    expect(lastRun(store, PROJECT)).toMatchObject({ step: "drawings", state: "going", drawn: 1, of: 2 });
    expect(news()).toBe("Drawing 2 of 2");
    // One that failed is behind it too, as the wall counts.
    await change("s1", { frameAssetId: null });
    await job("3", { type: "draw", input: { shotId: "shot-s1" }, status: "failed", error: "No." });
    expect(news()).toBe("Drawing 2 of 2");
  });

  it("says what it waits for", async () => {
    await board(1);
    await job("1", { type: "draw", input: { shotId: "shot-s2" }, status: "queued", attempt: 0, notBefore: "2999-01-01T00:00:00Z", progress: { message: "Drawing waits until Saturday, so your other agents have room." } });
    expect(lastRun(store, PROJECT)?.state).toBe("waiting");
    expect(news()).toBe("Waits until Saturday");
    expect(needsOf(store)).toEqual([]);
  });

  it("is the newest one, and stopped when he stopped it", async () => {
    await board(1);
    await job("1", { type: "draw", input: { shotId: "shot-s1" } });
    await job("2", { type: "draw", input: { shotId: "shot-s2" }, status: "cancelled" });
    expect(lastRun(store, PROJECT)).toMatchObject({ id: "run-1", state: "stopped", drawn: 1, of: 2 });
    expect(news()).toBeUndefined();
    await job("3", { type: "draw", input: { shotId: "shot-s2" }, status: "running" }, "run-2");
    expect(lastRun(store, PROJECT)).toMatchObject({ id: "run-2", state: "going" });
  });
});

describe("a run that couldn't finish", () => {
  it("has more to do when nobody went on after a drawing that crashed", async () => {
    await board(0);
    await job("1", { type: "draw", input: { shotId: "shot-s1" }, status: "failed", error: "The worker stopped three times." });
    expect(lastRun(store, PROJECT)).toMatchObject({ state: "failed", drawn: 0, of: 2, missing: 1, why: "The worker stopped three times." });
    // The other one was tried too, so the run did what it could.
    await job("2", { type: "draw", input: { shotId: "shot-s2" }, status: "failed", error: "It was refused." });
    expect(lastRun(store, PROJECT)).toMatchObject({ state: "done", missing: 2 });
  });

  it("tells him of a scene that may not be drawn, which has no job to say so, and not when he stopped the run himself", async () => {
    await board(1);
    await job("1", { type: "write", result: { sceneIds: ["s1", "s2"], shotIds: ["shot-s1", "shot-s2"] } });
    await job("2", { type: "draw", input: { shotId: "shot-s1" }, status: "running" });
    expect(lastRun(store, PROJECT)).toMatchObject({ state: "going", missing: 0 });
    await change("2", { status: "succeeded" });
    expect(lastRun(store, PROJECT)).toMatchObject({ state: "done", drawn: 1, of: 2, missing: 1 });
    expect(needsOf(store)).toMatchObject([{ text: "Look at 1 scene without a drawing", about: "The Window" }]);
    // He asks for the rest, and stops it.
    await job("3", { type: "draw", input: { shotId: "shot-s2" }, status: "cancelled" }, "run-2");
    expect(lastRun(store, PROJECT)).toMatchObject({ state: "stopped", missing: 0 });
    expect(needsOf(store)).toEqual([]);
    // Another run of only the drawings still knows what the script brought.
    await job("4", { type: "draw", input: { shotId: "shot-s1" } }, "run-3");
    expect(lastRun(store, PROJECT)).toMatchObject({ state: "done", missing: 1 });
  });

  it("tells him also when none of them may be drawn, so that no drawing was ever started", async () => {
    await board(0);
    await job("1", { type: "write", result: { sceneIds: ["s1", "s2"], shotIds: ["shot-s1", "shot-s2"] } });
    expect(lastRun(store, PROJECT)).toMatchObject({ step: "script", state: "done", missing: 2 });
    expect(needsOf(store)).toMatchObject([{ text: "Look at 2 scenes without a drawing" }]);
    expect(news()).toBeUndefined();
  });

  it("isn't one because he adds a scene later", async () => {
    await board(2);
    await job("1", { type: "draw", input: { shotId: "shot-s1" } });
    await create("scene", "s3", { order: "a9", title: "One more", status: "open", action: "Rain.", sound: "" });
    await create("shot", "shot-s3", { sceneId: "s3", order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
    expect(lastRun(store, PROJECT)).toMatchObject({ state: "done", drawn: 2, of: 3 });
  });

  it("is one line for the scenes without a drawing, and none once they have one", async () => {
    await board(0);
    for (const id of ["s1", "s2"]) await job(`draw-${id}`, { type: "draw", input: { shotId: `shot-${id}` }, status: "failed", error: "It was refused." });
    expect(needsOf(store)).toMatchObject([{ text: "Look at 2 scenes without a drawing", about: "The Window · It was refused.", href: `/p/${PROJECT}/rough-cut` }]);
    expect(news()).toBeUndefined();
    await create("asset", "his", picture("his"), null);
    await change("s1", { frameAssetId: "his" });
    expect(needsOf(store)).toMatchObject([{ text: "Look at 1 scene without a drawing" }]);
    await change("s2", { frameAssetId: "his" });
    expect(needsOf(store)).toEqual([]);
  });

  it("says why there is no script, until there is one", async () => {
    ({ store, studio, reload } = await openFilm([]));
    await job("1", { type: "pitch", status: "failed", error: "None of the writers answered." });
    expect(needsOf(store)).toMatchObject([{ text: "None of the writers answered." }]);
    await create("scene", "s1", { order: "a0", title: "By hand", status: "open", action: "", sound: "" });
    expect(needsOf(store)).toEqual([]);
  });
});

describe("a film that got drawn while he was away", () => {
  const done = async () => {
    await board(2);
    await job("1", { type: "draw", input: { shotId: "shot-s1" }, status: "running" });
  };
  const cover = () => render(<StoreProvider store={store}><Cover projectId={PROJECT} /></StoreProvider>);
  const ready = () => screen.queryByRole("button", { name: "Watch The Window" });

  it("is ready to watch, and one press opens it large at the start", async () => {
    await done();
    cover();
    expect(screen.getByText("Drawing 2 of 2")).toBeTruthy();
    await change("1", { status: "succeeded" });
    await waitFor(() => expect(ready()).toBeTruthy());
    expect(screen.queryByText("Rough Cut")).toBeNull();
    fireEvent.click(ready() as HTMLElement);
    expect(here()).toEqual({ kind: "project", id: PROJECT, room: "rough-cut", at: { scene: "s1", f: 0, open: "scene" } });
  });

  it("comes first on Home when he is back, and doesn't jump there while he looks", async () => {
    await done();
    await create("project", "newer", { type: "commercial", title: "Newer", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, null);
    await vi.waitFor(() => expect(store.hasProject("newer")).toBe(true));
    const titles = () => screen.getAllByRole("heading", { level: 3 }).map(({ textContent }) => textContent);
    render(<StoreProvider store={store}><Home /></StoreProvider>);
    expect(titles()).toEqual(["Newer", "The Window"]);
    await change("1", { status: "succeeded" });
    await waitFor(() => expect(ready()).toBeTruthy());
    expect(titles()).toEqual(["Newer", "The Window"]);
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(titles()).toEqual(["The Window", "Newer"]));
  });

  it("is no news when it was in front of him, also when he opens it another way", async () => {
    await done();
    const place = { kind: "project" as const, id: PROJECT, room: "script", at: {} };
    const page = render(<StoreProvider store={store}><ProjectScreen place={place} onCrew={() => undefined} /></StoreProvider>);
    await change("1", { status: "succeeded" });
    await waitFor(() => expect(news()).toBeUndefined());
    page.unmount();
    cover();
    expect(ready()).toBeNull();
    expect(screen.getByText("Rough Cut")).toBeTruthy();
  });

  it("stays news while the page with it lies behind another window", async () => {
    await done();
    const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const place = { kind: "project" as const, id: PROJECT, room: "script", at: {} };
    render(<StoreProvider store={store}><ProjectScreen place={place} onCrew={() => undefined} /></StoreProvider>);
    await change("1", { status: "succeeded" });
    await vi.waitFor(() => expect(news()).toBe("Ready to watch"));
    seen.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    expect(news()).toBeUndefined();
    seen.mockRestore();
  });

  it("is no news on his other devices once he has seen it on one", async () => {
    await done();
    const phone = await reload();
    await vi.waitFor(() => expect(phone.hasProject(PROJECT)).toBe(true));
    await change("1", { status: "succeeded" });
    await vi.waitFor(() => expect(runNews(phone, PROJECT)?.text).toBe("Ready to watch"));
    const before = store.get("project", PROJECT);
    store.see(PROJECT, lastRun(store, PROJECT)?.at ?? "");
    expect(news()).toBeUndefined();
    await vi.waitFor(() => expect(runNews(phone, PROJECT)).toBeUndefined());
    // Looking is no work: the film doesn't move to the front, and nothing says that he changed it.
    for (const each of [store, phone]) expect(each.get("project", PROJECT)).toMatchObject({ updatedAt: before?.updatedAt, updatedBy: before?.updatedBy });
    expect((await store.api.history(PROJECT)).map(({ label }) => label)).toEqual(["Seed"]);
    // The next run is news again.
    await job("9", { type: "draw", input: { shotId: "shot-s2" } }, "run-2");
    await vi.waitFor(() => expect(runNews(phone, PROJECT)?.text).toBe("Ready to watch"));
    phone.close();
  });
});

describe("a look at a film", () => {
  const at = "2099-01-01T00:00:00Z";
  beforeEach(async () => void ({ store, studio, reload } = await openFilm([{ id: "s1", title: "Kitchen" }])));
  const inStudio = () => studio.entities.get(PROJECT)?.data as { seenAt?: string; title?: string } | undefined;

  it("isn't in the way of undo, nor of the words he is in", async () => {
    store.edit("scene", "s1", "title", "The ki");
    store.see(PROJECT, at);
    store.edit("scene", "s1", "title", "The kitchen");
    await vi.waitFor(() => expect(inStudio()?.seenAt).toBe(at));
    expect(store.undo()?.label).toBe("Edit scene");
    expect(store.get("scene", "s1")?.data.title).toBe("Kitchen");
    expect(store.undo()).toBeNull();
    expect(store.get("project", PROJECT)?.data.seenAt).toBe(at);
  });

  it("is written once, and never goes back", async () => {
    store.see(PROJECT, at);
    await vi.waitFor(() => expect(inStudio()?.seenAt).toBe(at));
    const seq = studio.entities.get(PROJECT)?.rev;
    store.see(PROJECT, at);
    store.see(PROJECT, "2020-01-01T00:00:00Z");
    store.change("Rename", (tx) => tx.patch("project", PROJECT, { title: "Later" }));
    await vi.waitFor(() => expect(inStudio()?.title).toBe("Later"));
    expect(studio.entities.get(PROJECT)?.rev).toBe((seq ?? 0) + 1);
    expect(inStudio()?.seenAt).toBe(at);
  });

  it("asks him nothing and says nothing when the studio won't have it, such as when the film is gone", async () => {
    studio.isDown = true;
    store.see(PROJECT, at);
    expect(store.waitingCount).toBe(0);
    await studio.write({ label: "Delete", ops: [{ op: "delete", id: PROJECT, baseRev: 1 }] }, { type: "owner", name: "Director" });
    studio.isDown = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.replica.serverCopy(PROJECT)?.deleted).toBe(true));
    await vi.waitFor(() => expect(store["outbox"].waiting).toEqual([]));
    expect(store.lostEdits()).toEqual([]);
    expect(store.notice).toBeFalsy();
    expect(store.get("project", PROJECT)).toBeUndefined();
  });

  it("stays behind when a film is made again in a studio that never had it", async () => {
    store.see(PROJECT, at);
    await vi.waitFor(() => expect(inStudio()?.seenAt).toBe(at));
    store.pin(PROJECT);
    await studio.write({ label: "Delete", ops: [{ op: "delete", id: PROJECT, baseRev: 1 }] });
    await vi.waitFor(() => expect(store.replica.serverCopy(PROJECT)?.deleted).toBe(true));
    store.edit("project", PROJECT, "title", "The Window, again");
    await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
    studio.entities.clear();
    vi.spyOn(store.api, "history").mockResolvedValue([]);
    await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
    await vi.waitFor(() => expect([...studio.entities.values()].map(({ data }) => data)).toMatchObject([{ title: "The Window, again" }]));
    expect([...studio.entities.values()][0]?.data).not.toHaveProperty("seenAt");
  });

  it("is still sent after a reload", async () => {
    studio.isDown = true;
    store.see(PROJECT, at);
    await store.saved();
    store.close();
    studio.isDown = false;
    store = await reload();
    await vi.waitFor(() => expect(inStudio()?.seenAt).toBe(at));
  });
});
