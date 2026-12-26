// A page that stays open while the studio goes to another release, or that opens on copies another release saved.
import { act, render } from "@testing-library/react";
import { openDB } from "idb";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAtWork } from "../player/at-work";
import { type DataOf, newId } from "../protocol";
import { followReleases, openNewPage } from "../shell/new-release";
import { go, here } from "../shell/router";
import { StatusLine } from "../shell/StatusLine";
import { FakeStudio } from "../test/studio";
import { StoreProvider } from ".";
import { Api } from "./api";
import { Store } from "./store";

const PROJECT = "p1";
const CUT = "c1";
const BEAT = "b1";
let studio: FakeStudio;
let database: string;
/** The page the studio has now. */
let served: string;
let dropLine: () => void;
const stores: Store[] = [];
const clip = { assetId: "song", at: 0, in: 0, frames: 96, gainDb: 0, fadeIn: 0, fadeOut: 0, sceneId: "s1" };
const mix = { tracks: [{ id: "music", role: "music" as const, name: "Music", clips: [clip], gainDb: 0, muted: false, solo: false }], scores: [], duckDb: -12, targetLufs: -16 };

const runs = (code: string) => document.querySelector("script")?.setAttribute("src", code);
const pageOf = (code: string) => `<!doctype html><html><head><script type="module" crossorigin src="${code}"></script></head><body></body></html>`;

/** How long the answers about a project take, for what he does before they are here. */
async function open(late = 0): Promise<Store> {
  const api = new Api(async (path, init) => {
    if (path === "/") return new Response(pageOf(served));
    if (path === "/api/events") {
      const line = new AbortController();
      dropLine = () => line.abort();
      return studio.fetch(path, { ...init, signal: AbortSignal.any([line.signal, ...(init?.signal ? [init.signal] : [])]) });
    }
    const answer = await studio.fetch(path, init);
    if (late > 0 && path.includes("project=")) await new Promise((done) => setTimeout(done, late));
    return answer;
  });
  const store = await Store.open({ database, api, pauseMs: 20 });
  stores.push(store);
  store.start();
  return store;
}
const ready = (store: Store) => vi.waitFor(() => expect([store.status, store.hasProject(PROJECT), store.copy]).toEqual(["live", true, `1 ${document.querySelector("script")?.getAttribute("src")}`]));
const inStudio = () => studio.entities.get(CUT)?.data as DataOf<"cut">;
const clipInStudio = () => inStudio().mix.tracks[0]?.clips[0];
/** Any change to the mix sends all of it. */
const duck = (store: Store, duckDb: number) => {
  const now = store.get("cut", CUT)?.data.mix;
  if (!now) throw new Error("There is no cut.");
  store.change("Duck the music", (tx) => tx.patch("cut", CUT, { mix: { ...now, duckDb } }));
};
/** The studio restarts with this release. Pages hear of it when the line breaks. */
function release(code: string): void {
  served = code;
  studio.revision = newId();
  dropLine();
}

beforeEach(async () => {
  document.head.innerHTML = '<script type="module" src="/a.js"></script>';
  served = "/a.js";
  localStorage.clear();
  studio = new FakeStudio();
  database = `release-${newId()}`;
  // A full read begins after the very first change.
  await studio.write({ label: "First", ops: [{ op: "create", kind: "brand", id: "wt", projectId: null, data: { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] } }] });
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: PROJECT, projectId: null, data: { type: "commercial", title: "Al Dente", stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false } },
      { op: "create", kind: "scene", id: "s1", projectId: PROJECT, data: { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" } },
      { op: "create", kind: "beat", id: BEAT, projectId: PROJECT, data: { sceneId: "s1", order: "a0", line: "Hot.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } },
      { op: "create", kind: "cut", id: CUT, projectId: PROJECT, data: { name: "Cut 01", number: 1, status: "draft", basis: {}, format: { width: 1920, height: 1080, fps: 24 }, sections: [], mix } },
    ],
  });
});
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  document.head.innerHTML = "";
});

/** What a page of another release left here: the same cut, without a field it didn't know. */
async function savedByAnOlderPage(): Promise<void> {
  const store = await open();
  await ready(store);
  await store.saved();
  store.close();
  const disk = await openDB(database);
  const cut = await disk.get("entities", CUT);
  delete cut.data.mix.tracks[0].clips[0].sceneId;
  await disk.put("entities", cut);
  await disk.put("meta", { ...(await disk.get("meta", "sync")), copy: "1 /older.js" }, "sync");
  disk.close();
}

it("keeps a field that the copy on this device had lost, though he edits before the whole one is here", async () => {
  await savedByAnOlderPage();
  const store = await open(120);
  expect(store.get("cut", CUT)?.data.mix.tracks[0]?.clips[0]).not.toHaveProperty("sceneId");
  duck(store, -20);
  await vi.waitFor(() => expect(inStudio().mix.duckDb).toBe(-20));
  expect(clipInStudio()?.sceneId).toBe("s1");
  expect(store.get("cut", CUT)?.data.mix.tracks[0]?.clips[0]?.sceneId).toBe("s1");
  expect(store.lostEdits()).toEqual([]);
});

describe("another release under an open page", () => {
  it("is read again when the page is still the same", async () => {
    const store = await open();
    await ready(store);
    const reads = () => studio.requests.filter((each) => each === "GET /api/sync").length;
    const before = reads();
    release("/a.js");
    await vi.waitFor(() => expect(reads()).toBeGreaterThanOrEqual(before + 2));
    duck(store, -20);
    await vi.waitFor(() => expect(inStudio().mix.duckDb).toBe(-20));
    expect(store.isOutdated).toBe(false);
  });

  it("holds back what an older page could spoil, and nothing else, until the new page sends it", async () => {
    const store = await open();
    await ready(store);
    release("/b.js");
    await vi.waitFor(() => expect(store.isOutdated).toBe(true));
    duck(store, -20);
    store.edit("beat", BEAT, "line", "Too hot.");
    await vi.waitFor(() => expect(studio.entities.get(BEAT)?.data).toMatchObject({ line: "Too hot." }));
    expect(inStudio().mix.duckDb).toBe(-12);
    expect(store.isHoldingBack).toBe(true);
    await store.saved();
    store.close();
    runs("/b.js");
    const next = await open();
    await vi.waitFor(() => expect(inStudio().mix.duckDb).toBe(-20));
    expect(clipInStudio()?.sceneId).toBe("s1");
    expect(next.get("beat", BEAT)?.data.line).toBe("Too hot.");
  });

  it("is noticed before an edit goes, by a page that slept through it", async () => {
    const store = await open();
    await ready(store);
    // The line still looks alive.
    served = "/b.js";
    studio.revision = newId();
    duck(store, -20);
    await vi.waitFor(() => expect(store.isOutdated).toBe(true));
    await store.saved();
    expect(inStudio().mix.duckDb).toBe(-12);
  });

  it("is noticed on the very first answer, by a page that reached the studio late", async () => {
    await ready(await open());
    for (const store of stores.splice(0)) store.close();
    // This page is from before, and the studio went on before it answered for the first time.
    served = "/b.js";
    const store = await open();
    duck(store, -20);
    await vi.waitFor(() => expect(store.isOutdated).toBe(true));
    await store.saved();
    expect(inStudio().mix.duckDb).toBe(-12);
  });

  it("never sends a change that was let go while the page asked", async () => {
    const store = await open();
    await ready(store);
    let answer = (_release: string) => {};
    const health = vi.spyOn(store.api, "health").mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    duck(store, -20);
    await vi.waitFor(() => expect(health).toHaveBeenCalledOnce());
    // As when all that is in it went into the next version of an approved cut.
    const [change] = store["outbox"].waiting;
    if (change) store["outbox"].remove(change);
    store.edit("beat", BEAT, "line", "Too hot.");
    answer(studio.revision);
    await vi.waitFor(() => expect(studio.entities.get(BEAT)?.data).toMatchObject({ line: "Too hot." }));
    expect(studio.requests.filter((each) => each === "POST /api/changes")).toHaveLength(1);
    expect(inStudio().mix.duckDb).toBe(-12);
  });

  it("asks again when the studio didn't say which release it runs", async () => {
    const store = await open();
    await ready(store);
    const health = vi.spyOn(store.api, "health").mockRejectedValueOnce(new TypeError("no answer")).mockRejectedValueOnce(new TypeError("no answer"));
    duck(store, -20);
    await vi.waitFor(() => expect(inStudio().mix.duckDb).toBe(-20));
    expect(health.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("keeps a line on this device that went out from the older page, for a page that opens with no line to the studio", async () => {
    const store = await open();
    await ready(store);
    release("/b.js");
    await vi.waitFor(() => expect(store.isOutdated).toBe(true));
    store.edit("beat", BEAT, "line", "Too hot.");
    await vi.waitFor(() => expect(studio.entities.get(BEAT)?.data).toMatchObject({ line: "Too hot." }));
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    await store.saved();
    store.close();
    runs("/b.js");
    studio.isDown = true;
    const next = await open();
    expect(next.get("beat", BEAT)?.data.line).toBe("Too hot.");
    // It goes out once more, and the studio knows it. What the crew wrote since stays.
    studio.isDown = false;
    await studio.write({ label: "Punch up", ops: [{ op: "patch", id: BEAT, baseRev: studio.entities.get(BEAT)?.rev ?? 0, patch: { line: "Far too hot." } }] });
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(next.waitingCount).toBe(0));
    await vi.waitFor(() => expect(next.get("beat", BEAT)?.data.line).toBe("Far too hot."));
    expect(studio.entities.get(BEAT)?.data).toMatchObject({ line: "Far too hot." });
    expect(next.lostEdits()).toEqual([]);
  });

  it("doesn't let the older page write its copies over whole ones", async () => {
    const store = await open();
    await ready(store);
    release("/b.js");
    await vi.waitFor(() => expect(store.isOutdated).toBe(true));
    await studio.write({ label: "Rename", ops: [{ op: "patch", id: PROJECT, baseRev: 1, patch: { title: "Later" } }] });
    await vi.waitFor(() => expect(store.get("project", PROJECT)?.data.title).toBe("Later"));
    await store.saved();
    const disk = await openDB(database);
    expect((await disk.get("entities", PROJECT)).data.title).toBe("Al Dente");
    disk.close();
  });
});

describe("the newer page", () => {
  const stops: (() => void)[] = [];
  beforeEach(() => go(`/p/${PROJECT}/edit`));
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    document.body.innerHTML = "";
  });
  async function outdated(): Promise<{ store: Store; load: ReturnType<typeof vi.fn<(href: string) => void>> }> {
    const store = await open();
    await ready(store);
    const load = vi.fn<(href: string) => void>();
    stops.push(followReleases(store, load));
    // Nothing is loaded while there is no newer one.
    go(`/p/${PROJECT}/script`);
    go(`/p/${PROJECT}/edit`);
    expect(load).not.toHaveBeenCalled();
    release("/b.js");
    await vi.waitFor(() => expect(store.isOutdated).toBe(true));
    return { store, load };
  }

  it("is what he gets when he goes to another room or page, and not within one", async () => {
    const { store, load } = await outdated();
    go(`/p/${PROJECT}/edit?f=12`);
    expect(here()).toMatchObject({ room: "edit", at: { f: 12 } });
    expect(load).not.toHaveBeenCalled();
    store.edit("beat", BEAT, "line", "Too hot.");
    go("/library");
    await vi.waitFor(() => expect(load).toHaveBeenCalledExactlyOnceWith("/library"));
    // The old page doesn't go there itself.
    expect(here()).toMatchObject({ kind: "project", room: "edit" });
  });

  it("waits for another time when the move would cut something off", async () => {
    const { store, load } = await outdated();
    const film = {};
    setAtWork(film, true);
    go("/library");
    setAtWork(film, false);
    document.body.innerHTML = '<button data-phase="listening"></button>';
    go("/projects");
    document.body.innerHTML = "";
    vi.spyOn(store.api, "upload").mockImplementation(() => new Promise(() => undefined));
    await store.uploads.attach(PROJECT, new File(["x"], "x.png", { type: "image/png" }), false);
    go("/library");
    expect(here()).toEqual({ kind: "page", page: "library" });
    for (const { id } of store.uploads.incoming()) store.uploads.cancel(id);
    // A film that is to play there would not, on a page that has just loaded.
    go(`/p/${PROJECT}/rough-cut`, { isHere: true });
    expect(load).not.toHaveBeenCalled();
    go("/");
    await vi.waitFor(() => expect(load).toHaveBeenCalledExactlyOnceWith("/"));
  });

  it("is offered when something he did waits for it, with every word on this device first", async () => {
    const { store } = await outdated();
    const line = render(createElement(StoreProvider, { store, children: createElement(StatusLine) }));
    expect(line.queryByRole("button", { name: "Open it" })).toBeNull();
    act(() => duck(store, -20));
    expect((await line.findByRole("button", { name: "Open it" })).closest("[role=status]")?.textContent).toContain("ALM has a new version.");
    line.unmount();
    store.edit("beat", BEAT, "line", "Too hot.");
    const reload = vi.fn<() => void>();
    await openNewPage(store, reload);
    expect(reload).toHaveBeenCalledOnce();
    store.close();
    runs("/b.js");
    const next = await open();
    expect(next.get("beat", BEAT)?.data.line).toBe("Too hot.");
    expect(next.get("cut", CUT)?.data.mix.duckDb).toBe(-20);
  });
});
