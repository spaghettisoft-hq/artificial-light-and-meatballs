// jsdom's File cannot be copied into IndexedDB. Node's can, as in a browser.
import { File as NodeFile } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeStudio } from "../test/studio";
import { type DataOf, newId } from "../protocol";
import { Api, type Fetch } from "./api";
import { Saver } from "./saver";
import { type Batch, Disk } from "./disk";
import { Store } from "./store";

const PROJECT = "p1";
const SCENE = "s1";

const project: DataOf<"project"> = {
  type: "commercial",
  title: "The Window",
  stage: "board",
  workspace: "studio",
  fps: 24,
  aspect: "16:9",
  archived: false,
};
const scene = (title: string, order = "a0"): DataOf<"scene"> => ({ order, title, status: "open", action: "", sound: "" });
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

let studio: FakeStudio;
let database: string;
let offline: boolean;
const open: Store[] = [];

/** A tab. Closing it without waiting is how these tests crash it. */
async function tab(options: { fetch?: Fetch; start?: boolean; name?: string } = {}): Promise<Store> {
  const line: Fetch = async (path, init) => {
    if (offline) throw new TypeError("offline");
    return studio.fetch(path, init);
  };
  const store = await Store.open({
    database: options.name ?? database,
    api: new Api(options.fetch ?? line),
    pauseMs: 30,
  });
  open.push(store);
  if (options.start !== false) {
    store.start();
    if (!offline) await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  }
  return store;
}

const title = (store: Store) => store.get("scene", SCENE)?.data.title;
const serverTitle = () => {
  const entity = studio.entities.get(SCENE);
  return entity?.kind === "scene" ? entity.data.title : null;
};
const sentChanges = () => studio.requests.filter((request) => request === "POST /api/changes").length;
const edits = async () => (await new Api(studio.fetch).history(SCENE)).filter((entry) => entry.label.startsWith("Edit"));
const byAgent = (patch: Record<string, unknown>, id = SCENE) =>
  studio.write({ label: "Punch up", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch }] });

beforeEach(async () => {
  studio = new FakeStudio();
  database = `test-${newId()}`;
  offline = false;
  localStorage.clear();
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: PROJECT, projectId: null, data: project },
      { op: "create", kind: "scene", id: SCENE, projectId: PROJECT, data: scene("The tree") },
      { op: "create", kind: "scene", id: "s2", projectId: PROJECT, data: scene("The call", "a1") },
    ],
  });
});

afterEach(() => {
  for (const store of open.splice(0)) store.close();
});

describe("editing", () => {
  it("shows an edit at once and sends a burst as one change", async () => {
    const store = await tab();
    const before = sentChanges();
    for (const text of ["T", "Th", "The oak"]) {
      store.edit("scene", SCENE, "title", text);
      expect(title(store)).toBe(text);
    }
    await vi.waitFor(() => expect(serverTitle()).toBe("The oak"));
    expect(sentChanges() - before).toBe(1);
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
  });

  it("starts a new change after a pause and for another field", async () => {
    const store = await tab();
    store.edit("scene", SCENE, "title", "One");
    store.edit("scene", SCENE, "action", "Pan left");
    await wait(60);
    store.edit("scene", SCENE, "action", "Pan right");
    await vi.waitFor(async () => expect(await edits()).toHaveLength(3));
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    expect(store.get("scene", SCENE)?.data).toMatchObject({ title: "One", action: "Pan right" });
  });

  it("applies several steps as one change", async () => {
    const store = await tab();
    store.change("Split scene", (tx) => {
      tx.patch("scene", SCENE, { title: "The tree, first half" });
      tx.create("scene", { projectId: PROJECT, data: scene("The tree, second half", "a0V") });
    });
    const titles = ["The tree, first half", "The tree, second half", "The call"];
    expect(store.list("scene", PROJECT).map((each) => each.data.title)).toEqual(titles);
    await vi.waitFor(() => expect(studio.entities.size).toBe(4));
  });

  it("keeps lists stable when another project changes", async () => {
    const store = await tab();
    const list = store.list("scene", PROJECT);
    await studio.write({ label: "Other", ops: [{ op: "create", kind: "scene", id: "x", projectId: "p9", data: scene("X") }] });
    await vi.waitFor(() => expect(store.get("scene", "x")).toBeDefined());
    expect(store.list("scene", PROJECT)).toBe(list);
  });
});

describe("crash safety", () => {
  it("has a keystroke on disk within 50 ms", async () => {
    offline = true;
    const store = await tab({ start: false });
    store.replica.accept([...studio.entities.values()]);
    store.edit("scene", SCENE, "title", "Saved");
    await wait(50);
    const raw = await new Promise<IDBDatabase>((done, fail) => {
      const request = indexedDB.open(database);
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(request.error);
    });
    const rows = await new Promise<unknown[]>((done) => {
      const request = raw.transaction("outbox").objectStore("outbox").getAll();
      request.onsuccess = () => done(request.result);
    });
    raw.close();
    expect(JSON.stringify(rows)).toContain("Saved");
  });

  it("delivers exactly one change after a kill between keystroke and send", async () => {
    const first = await tab();
    const before = sentChanges();
    first.edit("scene", SCENE, "title", "The o");
    first.edit("scene", SCENE, "title", "The oak");
    await wait(10);
    first.close();
    expect(sentChanges()).toBe(before);

    const second = await tab();
    expect(title(second)).toBe("The oak");
    await vi.waitFor(() => expect(serverTitle()).toBe("The oak"));
    await vi.waitFor(() => expect(second.waitingCount).toBe(0));
    second.close();
    const third = await tab();
    await vi.waitFor(() => expect(third.waitingCount).toBe(0));
    expect(await edits()).toHaveLength(1);
  });

  it("changes nothing when a kill before the disk let go of a change sends it again", async () => {
    const write = Disk.prototype.write;
    const stuck = vi.spyOn(Disk.prototype, "write").mockImplementation(function keep(this: Disk, { remove: _, ...batch }) {
      return write.call(this, batch);
    });
    const first = await tab();
    first.edit("scene", SCENE, "title", "The oak");
    await vi.waitFor(() => expect(serverTitle()).toBe("The oak"));
    await vi.waitFor(() => expect(first.waitingCount).toBe(0));
    first.close();
    stuck.mockRestore();
    await byAgent({ title: "The elm" });
    const before = sentChanges();

    const second = await tab();
    await vi.waitFor(() => expect(second.waitingCount).toBe(0));
    expect(sentChanges()).toBe(before + 1);
    await vi.waitFor(() => expect(title(second)).toBe("The elm"));
    expect(serverTitle()).toBe("The elm");
    expect(second.lostEdits()).toEqual([]);
    expect(await edits()).toHaveLength(1);
  });

  it("keeps the last keystroke when the page closes before IndexedDB can answer", async () => {
    const first = await tab();
    first.edit("scene", SCENE, "title", "The o");
    await first.saved();
    first.edit("scene", SCENE, "title", "The oak");
    window.dispatchEvent(new Event("pagehide"));
    first.close();
    // Whatever the disk managed, the journal alone must be enough.
    expect(Object.values({ ...localStorage }).join()).toContain("The oak");
    const second = await tab();
    expect(title(second)).toBe("The oak");
    await vi.waitFor(() => expect(serverTitle()).toBe("The oak"));
    await vi.waitFor(() => expect(Object.keys({ ...localStorage }).filter((name) => !name.endsWith(".settings"))).toEqual([]));
  });

  it("does not repeat a change whose reply was lost", async () => {
    let dropped = false;
    const store = await tab({
      fetch: async (path, init) => {
        const response = await studio.fetch(path, init);
        if (path === "/api/changes" && !dropped) {
          dropped = true;
          throw new TypeError("connection lost");
        }
        return response;
      },
    });
    store.edit("scene", SCENE, "title", "Once");
    await vi.waitFor(() => expect(dropped).toBe(true));
    store.close();
    await tab();
    await vi.waitFor(() => expect(serverTitle()).toBe("Once"));
    await wait(30);
    expect(await edits()).toHaveLength(1);
  });

  it("survives 100 rounds of typing and crashing", async () => {
    let name = "The tree";
    const first = await tab();
    await first.saved();
    first.close();
    for (let round = 0; round < 100; round += 1) {
      offline = round % 3 === 0;
      const store = await tab({ start: false });
      expect(title(store), `round ${round}`).toBe(name);
      store.start();
      name = `Round ${round}`;
      store.edit("scene", SCENE, "title", name);
      if (round % 2 === 0) await store.saved();
      else window.dispatchEvent(new Event("pagehide"));
      store.close();
    }
    offline = false;
    const last = await tab();
    await vi.waitFor(() => expect(last.waitingCount).toBe(0));
    expect(serverTitle()).toBe("Round 99");
  });
});

describe("offline", () => {
  it("queues edits, then sends them in order", async () => {
    const store = await tab();
    offline = true;
    store.edit("scene", SCENE, "title", "First");
    await wait(40);
    store.edit("scene", SCENE, "title", "Second");
    store.change("Reorder", (tx) => tx.patch("scene", "s2", { order: "Zz" }));
    await wait(40);
    expect(store.waitingCount).toBe(3);
    offline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    expect((await edits()).map((entry) => entry.after?.title)).toEqual(["Second", "First"]);
    expect(store.list("scene", PROJECT).map((each) => each.id)).toEqual(["s2", SCENE]);
  });

  it("opens from disk with no network at all", async () => {
    const first = await tab();
    await first.saved();
    first.close();
    offline = true;
    const second = await tab();
    expect(title(second)).toBe("The tree");
    await vi.waitFor(() => expect(second.status).toBe("offline"));
  });

  it("catches up on what it missed, including deletes, after a gap too long to replay", async () => {
    const first = await tab();
    await first.saved();
    first.close();
    await studio.write({ label: "Cut", ops: [{ op: "delete", id: "s2", baseRev: 1 }] });
    await byAgent({ title: "New title" });
    studio.oldestEvent = studio.seq + 1;
    const second = await tab();
    await vi.waitFor(() => expect(title(second)).toBe("New title"));
    expect(second.get("scene", "s2")).toBeUndefined();
  });
});

describe("live updates", () => {
  it("shows an edit from somewhere else", async () => {
    const store = await tab();
    await byAgent({ title: "From the crew" });
    await vi.waitFor(() => expect(title(store)).toBe("From the crew"));
  });

  it("never lets a late server copy replace text still being typed", async () => {
    const store = await tab();
    store.edit("scene", SCENE, "title", "Mine");
    await byAgent({ action: "Hold on the tree" });
    await vi.waitFor(() => expect(store.get("scene", SCENE)?.data.action).toBe("Hold on the tree"));
    expect(title(store)).toBe("Mine");
    await vi.waitFor(() => expect(serverTitle()).toBe("Mine"));
    expect(store.heldEdit(SCENE, "title")).toBeNull();
  });
});

describe("collisions", () => {
  async function collide(): Promise<Store> {
    const store = await tab();
    offline = true;
    store.edit("scene", SCENE, "title", "Mine");
    await byAgent({ title: "Theirs" });
    await wait(40);
    offline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.heldEdit(SCENE, "title")).not.toBeNull());
    return store;
  }

  it("keeps both texts, on screen and across a restart", async () => {
    const store = await collide();
    expect(title(store)).toBe("Mine");
    expect(store.heldEdit(SCENE, "title")?.field).toMatchObject({ yours: "Mine", theirs: "Theirs" });
    await store.saved();
    store.close();
    const next = await tab();
    expect(next.heldEdit(SCENE, "title")?.field).toMatchObject({ yours: "Mine", theirs: "Theirs" });
  });

  it("writes yours over theirs when asked, with anything typed since", async () => {
    const store = await collide();
    store.edit("scene", SCENE, "title", "Mine, better");
    const held = store.heldEdit(SCENE, "title");
    store.resolve(held?.changeId ?? "", "yours");
    await vi.waitFor(() => expect(serverTitle()).toBe("Mine, better"));
    expect(store.heldEdit(SCENE, "title")).toBeNull();
  });

  it("takes theirs when asked", async () => {
    const store = await collide();
    store.resolve(store.heldEdit(SCENE, "title")?.changeId ?? "", "theirs");
    expect(title(store)).toBe("Theirs");
    expect(store.waitingCount).toBe(0);
    expect(serverTitle()).toBe("Theirs");
  });

  it("notices when the text under the caret had already changed", async () => {
    const store = await tab();
    await byAgent({ title: "Theirs" });
    await vi.waitFor(() => expect(title(store)).toBe("Theirs"));
    store.edit("scene", SCENE, "title", "The tree!", "The tree");
    expect(store.heldEdit(SCENE, "title")?.field).toMatchObject({ yours: "The tree!", theirs: "Theirs" });
    await wait(50);
    expect(serverTitle()).toBe("Theirs");
  });

  it("gives back words typed into a scene that was deleted meanwhile", async () => {
    const store = await tab();
    offline = true;
    store.edit("scene", SCENE, "title", "My last word");
    await studio.write({ label: "Cut scene", ops: [{ op: "delete", id: SCENE, baseRev: 1 }] });
    await wait(40);
    offline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.lostEdits()[0]?.words).toEqual(["My last word"]));
    // It stays where he was writing, with his words in it, until he decides.
    expect(title(store)).toBe("My last word");
    await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
    expect(title(store)).toBe("My last word");
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    expect(serverTitle()).toBe("My last word");
    expect(studio.entities.get(SCENE)?.deleted).toBe(false);
  });

  it("does not delete something that changed before the director saw it", async () => {
    const store = await tab();
    offline = true;
    store.edit("scene", SCENE, "action", "Pan left");
    store.change("Delete scene", (tx) => tx.delete(SCENE));
    await byAgent({ title: "A better title" });
    offline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.notice?.text).toContain("still here"));
    expect(store.get("scene", SCENE)?.data).toMatchObject({ title: "A better title", action: "Pan left" });
    expect(studio.entities.get(SCENE)?.deleted).toBe(false);
    expect(store.waitingCount).toBe(0);
  });

  it("deletes something only the director changed, even when all of it was queued", async () => {
    const store = await tab();
    offline = true;
    store.edit("scene", SCENE, "title", "Never mind");
    store.change("Delete scene", (tx) => tx.delete(SCENE));
    offline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(studio.entities.get(SCENE)?.deleted).toBe(true));
    expect(store.notice).toBeNull();
  });

  it("sends words under a new ID when theirs was already used", async () => {
    const store = await tab();
    const id = newId();
    await studio.write({ id, label: "Older words", ops: [{ op: "patch", id: "s2", baseRev: 1, patch: { title: "Older" } }] });
    store.change("Edit scene", (tx) => tx.patch("scene", SCENE, { title: "Newer" }), id);
    await vi.waitFor(() => expect(serverTitle()).toBe("Newer"));
    store.undo();
    await vi.waitFor(() => expect(serverTitle()).toBe("The tree"));
  });

  it("keeps text the studio refuses, with its reason", async () => {
    const store = await tab();
    store.change("Approve", (tx) => tx.patch("scene", SCENE, { status: "approved" }));
    store.edit("scene", SCENE, "title", "Too late");
    await vi.waitFor(() => expect(store.heldEdit(SCENE, "title")?.message).toContain("is approved"));
    expect(title(store)).toBe("Too late");
  });
});

describe("undo", () => {
  it("takes back a typing burst and puts it back", async () => {
    const store = await tab();
    store.edit("scene", SCENE, "title", "A");
    store.edit("scene", SCENE, "title", "Again");
    store.undo();
    expect(title(store)).toBe("The tree");
    store.redo();
    expect(title(store)).toBe("Again");
    store.undo();
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    expect(serverTitle()).toBe("The tree");
  });

  it("walks back through mixed changes, deletes included", async () => {
    const store = await tab();
    store.change("Delete scene", (tx) => tx.delete("s2"));
    store.edit("scene", SCENE, "title", "Edited");
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    store.undo();
    expect(store.list("scene", PROJECT)).toHaveLength(1);
    store.undo();
    expect(store.list("scene", PROJECT).map((each) => each.data.title)).toEqual(["The tree", "The call"]);
    await vi.waitFor(() => expect(studio.entities.get("s2")?.deleted).toBe(false));
    expect(store.undo()).toBeNull();
  });

  it("goes past a finished render to what the director did", async () => {
    const store = await tab();
    store.projectOnScreen = PROJECT;
    const format = { width: 1920, height: 1080, fps: 24 };
    const mix = { tracks: [], scores: [], duckDb: 0, targetLufs: -14 };
    store.change("Make a cut", (tx) => tx.create("cut", { id: "c1", projectId: PROJECT, data: { name: "Cut 01", number: 1, status: "draft", sections: [], mix, format, basis: {} } }));
    store.change("Trim a shot", (tx) => tx.patch("cut", "c1", { mix: { ...mix, duckDb: -6 } }));
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    const made = { sha256: "f", name: "film.mp4", mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "render", silentOnly: false, workspace: "studio", tags: [], derived: {} };
    await studio.write({ label: "Store a file", ops: [{ op: "create", kind: "asset", id: "film", projectId: PROJECT, data: made }] });
    await byAgent({ renderAssetId: "film", status: "ready" }, "c1");
    await vi.waitFor(() => expect(store.get("cut", "c1")?.data.renderAssetId).toBe("film"));
    expect(store.undo()?.label).toBe("Trim a shot");
    expect(store.get("cut", "c1")?.data.mix.duckDb).toBe(0);
    expect(store.get("asset", "film")).toBeDefined();
  });

  it("goes past the drawing of a place that lands after his words, and not past another one he asked for", async () => {
    const store = await tab();
    store.projectOnScreen = PROJECT;
    await studio.write({ label: "Add a place", ops: [{ op: "create", kind: "set", id: "porch", projectId: PROJECT, data: { name: "The porch", category: "location", description: "A blue door.", notes: "", referenceAssetIds: [] } }] });
    await vi.waitFor(() => expect(store.get("set", "porch")).toBeDefined());
    store.edit("scene", SCENE, "title", "Mine");
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    const drawing = () => store.get("set", "porch")?.data.emptyAssetId;
    await byAgent({ emptyFrom: "A blue door.", emptyAssetId: "first" }, "porch");
    await vi.waitFor(() => expect(drawing()).toBe("first"));
    store.undo();
    expect([title(store), drawing()]).toEqual(["The tree", "first"]);
    await byAgent({ emptyAssetId: "second" }, "porch");
    await vi.waitFor(() => expect(drawing()).toBe("second"));
    store.undo();
    expect(drawing()).toBe("first");
  });

  it("goes past the first cut, which ALM puts together by itself, and not past a later one", async () => {
    const store = await tab();
    store.projectOnScreen = PROJECT;
    store.edit("scene", SCENE, "title", "Mine");
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    const cut = (id: string, number: number) => {
      const data = { name: `Cut 0${number}`, number, status: "draft", sections: [], mix: { tracks: [], scores: [], duckDb: 0, targetLufs: -14 }, format: { width: 1920, height: 1080, fps: 24 }, basis: {} };
      return studio.write({ label: "Make a cut", ops: [{ op: "create", kind: "cut", id, projectId: PROJECT, data }, { op: "patch", id: PROJECT, baseRev: studio.entities.get(PROJECT)?.rev ?? 0, patch: { mainCutId: id } }] });
    };
    await cut("c1", 1);
    await vi.waitFor(() => expect(store.get("cut", "c1")).toBeDefined());
    store.undo();
    expect(title(store)).toBe("The tree");
    expect(store.get("cut", "c1")).toBeDefined();
    await cut("c2", 2);
    await vi.waitFor(() => expect(store.get("cut", "c2")).toBeDefined());
    store.undo();
    expect(store.get("cut", "c2")).toBeUndefined();
  });

  it("undoes an agent's edit in the project on screen, and nowhere else", async () => {
    const store = await tab();
    await byAgent({ title: "Agent title" });
    await vi.waitFor(() => expect(title(store)).toBe("Agent title"));
    expect(store.undo()).toBeNull();
    store.projectOnScreen = PROJECT;
    expect(store.undo()?.author.name).toBe("Crew");
    expect(title(store)).toBe("The tree");
    await vi.waitFor(() => expect(serverTitle()).toBe("The tree"));
  });

  it("passes over what the worker does, such as a take arriving", async () => {
    const store = await tab();
    store.projectOnScreen = PROJECT;
    store.edit("scene", SCENE, "title", "Mine");
    const job = { type: "derive", input: {}, status: "succeeded", attempt: 1 };
    await studio.write({ label: "A take arrived", ops: [{ op: "create", kind: "job", id: "j1", projectId: PROJECT, data: job }] });
    await vi.waitFor(() => expect(store.get("job", "j1")).toBeTruthy());
    store.undo();
    expect(title(store)).toBe("The tree");
  });

  it("leaves a newer edit alone and says so", async () => {
    const store = await tab();
    store.edit("scene", SCENE, "title", "Mine");
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    await byAgent({ title: "Newer" });
    await vi.waitFor(() => expect(title(store)).toBe("Newer"));
    store.undo();
    await vi.waitFor(() => expect(store.notice?.text).toContain("changed again"));
    expect(title(store)).toBe("Newer");
  });
});

describe("when IndexedDB refuses a write", () => {
  it("never puts an older copy over a newer one that still waits", async () => {
    const written: Batch[] = [];
    let go = () => {};
    const slow = new Promise<void>((done) => (go = done));
    const saver = new Saver({
      write: async (batch) => {
        written.push(batch);
        await slow;
      },
    });
    const [entity] = [...studio.entities.values()];
    if (!entity) throw new Error("the studio was not seeded");
    saver.queue({ meta: { cursor: 1, projects: [] } });
    // The deletion is here, and then the answer to a change that was sent twice.
    saver.queue({ entities: [{ ...entity, rev: 3, deleted: true }] });
    saver.queue({ entities: [{ ...entity, rev: 2 }] });
    go();
    await saver.idle();
    expect(written.at(-1)?.entities).toMatchObject([{ rev: 3, deleted: true }]);
  });

  it("keeps the whole batch, so the cursor never passes an edit that is not on disk", async () => {
    vi.useFakeTimers();
    const disk: Batch[] = [];
    let refuse = true;
    const saver = new Saver({
      write: async (batch) => {
        if (refuse) throw new DOMException("full", "QuotaExceededError");
        disk.push(batch);
      },
    });
    const [entity] = [...studio.entities.values()];
    if (!entity) throw new Error("the studio was not seeded");
    saver.queue({ entities: [entity], remove: ["sent"], meta: { cursor: 5, projects: [] } });
    await saver.idle();
    refuse = false;
    saver.queue({ meta: { cursor: 6, projects: [] } });
    await saver.idle();
    expect(disk).toEqual([{ entities: [entity], save: [], remove: ["sent"], reset: false, meta: { cursor: 6, projects: [] } }]);

    refuse = true;
    saver.queue({ remove: ["later"] });
    await saver.idle();
    refuse = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(disk.at(-1)?.remove).toEqual(["later"]);
    vi.useRealTimers();
  });
});

describe("filling the device", () => {
  it("keeps the newest copy on disk when an older one arrives late", async () => {
    const store = await tab();
    const late = studio.entities.get(SCENE);
    await byAgent({ title: "The orange tree" });
    await vi.waitFor(() => expect(title(store)).toBe("The orange tree"));
    store.take(late ? [late] : []);
    await store.saved();
    store.close();
    expect(title(await tab({ start: false }))).toBe("The orange tree");
  });

  it("tries a project again when its fetch fails on a healthy line", async () => {
    let failed = 0;
    const store = await tab({
      start: false,
      fetch: async (path, init) => {
        if (path.includes("scope=project") && failed === 0) {
          failed += 1;
          return new Response("busy", { status: 503 });
        }
        return studio.fetch(path, init);
      },
    });
    store.start();
    await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
    expect(failed).toBe(1);
  });

  it("treats a project made offline as complete, before and after a reload", async () => {
    offline = true;
    const make = (store: Store) => {
      let id = "";
      store.change("Capture", (tx) => {
        id = tx.create("project", { projectId: null, data: { ...project, title: "Offline" } });
      });
      return id;
    };
    const first = await tab();
    const id = make(first);
    expect(first.hasProject(id)).toBe(true);
    await first.saved();
    first.close();
    expect((await tab()).hasProject(id)).toBe(true);
  });
});

describe("attachments", () => {
  it("sends a file only after the project it belongs to, however slow that is", async () => {
    const order: string[] = [];
    const store = await tab({
      fetch: async (path, init) => {
        if (init?.method === "POST" && path === "/api/changes") await new Promise((resolve) => setTimeout(resolve, 80));
        const answer = await studio.fetch(path, init);
        if (init?.method === "POST") order.push(path);
        return answer;
      },
    });
    let id = "";
    store.change("Capture an idea", (tx) => {
      id = tx.create("project", { projectId: null, data: { ...project, title: "New" } });
    });
    await store.uploads.attach(id, new File(["frames"], "clip.mp4", { type: "video/mp4" }), false);
    await vi.waitFor(() => expect(store.list("reference", id)).toHaveLength(1));
    expect(order.slice(0, 2)).toEqual(["/api/changes", "/api/uploads"]);
  });

  it("sends a file added while another is on its way, and asks for silence", async () => {
    const asked: unknown[] = [];
    const store = await tab({
      fetch: async (path, init) => {
        if (path === "/api/uploads") {
          asked.push(JSON.parse(String(init?.body)));
          await wait(30);
        }
        return studio.fetch(path, init);
      },
    });
    const file = (name: string) => new NodeFile([name], name, { type: "video/mp4" }) as unknown as File;
    await store.uploads.attach(PROJECT, file("one.mp4"), true);
    await store.uploads.attach(PROJECT, file("two.mp4"), false);
    await vi.waitFor(() => expect(store.list("reference", PROJECT)).toHaveLength(2));
    expect(asked).toMatchObject([{ silentOnly: true }, { silentOnly: false }]);
  });

  const png = (name: string) => new NodeFile([name], name, { type: "image/png" }) as unknown as File;

  it("keeps a new idea's file until the studio has the idea", async () => {
    let holding = true;
    const store = await tab({
      fetch: async (path, init) => {
        // Files get through, and the change that makes the project does not yet.
        if (holding && path === "/api/changes") throw new TypeError("dropped");
        return studio.fetch(path, init);
      },
    });
    store.change("Capture", (tx) => tx.create("project", { id: "new", projectId: null, data: { ...project, type: "commercial", stage: "idea", workspace: "studio", aspect: "16:9" } }));
    await store.uploads.attach("new", png("park.png"), false);
    await wait(60);
    expect(store.uploads.waitingFor("new")).toHaveLength(1);
    holding = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.list("reference", "new")).toHaveLength(1));
    expect(store.notice).toBeNull();
  });

  it("keeps a file on the device while nothing else there remembers where it goes", async () => {
    let holding = false;
    const store = await tab({
      fetch: async (path, init) => {
        if (holding && path === "/api/changes") throw new TypeError("dropped");
        return studio.fetch(path, init);
      },
    });
    await store.saved();
    holding = true;
    const refuse = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    const write = vi.spyOn(Disk.prototype, "write").mockImplementation(async () => refuse());
    const item = vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    await store.uploads.attach(PROJECT, png("park.png"), false);
    await vi.waitFor(() => expect(store.uploads.waitingFor(PROJECT)).toHaveLength(0));
    store.close();
    write.mockRestore();
    item.mockRestore();
    holding = false;
    const next = await tab();
    await vi.waitFor(() => expect(next.list("reference", PROJECT)).toHaveLength(1));
    await vi.waitFor(async () => expect(next.uploads.waitingFor(PROJECT)).toHaveLength(0));
  });

  it("uploads a file once and adds it to its project, even after a crash", async () => {
    offline = true;
    const first = await tab();
    await first.uploads.attach(PROJECT, new NodeFile(["frame"], "park.png", { type: "image/png" }) as unknown as File, false);
    first.close();
    offline = false;
    const second = await tab();
    await vi.waitFor(() => expect(second.list("reference", PROJECT)).toHaveLength(1));
    expect(second.list("reference", PROJECT)[0]?.data.title).toBe("park.png");
    await vi.waitFor(() => expect(second.uploads.waitingFor(PROJECT)).toHaveLength(0));
  });

  it("waits for a word about a clip's sound, sends the rest meanwhile, and keeps the sound when asked", async () => {
    const asked: { name: string; silentOnly: boolean }[] = [];
    const store = await tab({
      fetch: async (path, init) => {
        if (path === "/api/uploads") asked.push(JSON.parse(String(init?.body)));
        return studio.fetch(path, init);
      },
    });
    const file = (name: string, type: string) => new NodeFile([name], name, { type }) as unknown as File;
    const goal = { to: "library" } as const;
    await store.uploads.add([file("clip.mp4", "video/mp4")], { projectId: null, silentOnly: true, goal, mayAsk: true });
    await store.uploads.add([file("song.mp3", "audio/mpeg")], { projectId: null, silentOnly: false, goal });
    await vi.waitFor(() => expect(asked).toMatchObject([{ name: "song.mp3" }]));
    const [clip] = store.uploads.incoming().filter(({ name }) => name === "clip.mp4");
    expect(clip?.phase).toBe("asking");
    store.uploads.keepSound(clip?.id ?? "");
    await vi.waitFor(() => expect(store.uploads.incoming()).toHaveLength(0));
    expect(asked[1]).toMatchObject({ name: "clip.mp4", silentOnly: false });
    expect(store.list("asset").map(({ data }) => data.name).sort()).toEqual(["clip.mp4", "song.mp3"]);
  });

  it("puts a dropped clip on its scene as a picked take, even after a crash", async () => {
    const first = await tab();
    await vi.waitFor(() => expect(first.list("scene", PROJECT).length).toBeGreaterThan(0));
    offline = true;
    const [scene] = first.list("scene", PROJECT);
    const clip = new NodeFile(["frames"], "pot.mp4", { type: "video/mp4" }) as unknown as File;
    await first.uploads.add([clip], { projectId: PROJECT, silentOnly: true, goal: { to: "frame", sceneId: scene?.id ?? "" } });
    first.close();
    offline = false;
    const second = await tab();
    await vi.waitFor(() => expect(second.list("take", PROJECT)).toHaveLength(1));
    const [take] = second.list("take", PROJECT);
    const [shot] = second.list("shot", PROJECT);
    expect(take?.data).toMatchObject({ shotId: shot?.id, number: 1, status: "picked" });
    expect(shot?.data).toMatchObject({ sceneId: scene?.id, pickedTakeId: take?.id });
    expect(second.get("scene", scene?.id)?.data.frameAssetId).toBeUndefined();
    // A take somebody else made waits on the same shot. It is not what he asks for next.
    const recipe = { provider: "higgsfield", model: "", prompt: "", params: {}, referenceAssetIds: [] };
    const made = { shotId: shot?.id ?? "", number: 2, assetId: take?.data.assetId ?? "", recipe, status: "ready" as const };
    await studio.write({ label: "Made", ops: [{ op: "create", kind: "take", id: "made", projectId: PROJECT, data: made }] });
    await vi.waitFor(() => expect(second.get("take", "made")).toBeDefined());
    // A picture dropped there next is what he wants to see. Both clips are still among the takes.
    const picture = new NodeFile(["still"], "pot.png", { type: "image/png" }) as unknown as File;
    await second.uploads.add([picture], { projectId: PROJECT, silentOnly: false, goal: { to: "frame", sceneId: scene?.id ?? "" } });
    await vi.waitFor(() => expect(second.get("scene", scene?.id)?.data.frameAssetId).toBeDefined());
    const picked = second.get("take", second.get("shot", shot?.id)?.data.pickedTakeId);
    expect(picked?.data).toMatchObject({ number: 3, assetId: second.get("scene", scene?.id)?.data.frameAssetId });
    expect(second.list("take", PROJECT).map(({ data }) => data.status).sort()).toEqual(["picked", "ready", "ready"]);
  });

  it("adds a dropped picture to a character once it is stored", async () => {
    const data = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
    await studio.write({ label: "Cast", ops: [{ op: "create", kind: "character", id: "gail", projectId: null, data }] });
    const store = await tab();
    await vi.waitFor(() => expect(store.get("character", "gail")).toBeDefined());
    const picture = new NodeFile(["look"], "look.png", { type: "image/png" }) as unknown as File;
    await store.uploads.add([picture], { projectId: null, silentOnly: false, goal: { to: "entity", kind: "character", id: "gail" } });
    await vi.waitFor(() => expect(store.get("character", "gail")?.data.referenceAssetIds).toHaveLength(1));
  });

  describe("a picture of somebody that counts as a photo", () => {
    const goal = { to: "entity", kind: "character", id: "gail", markPhoto: true } as const;
    const add = (store: Store) => store.uploads.add([png("gail.png")], { projectId: null, silentOnly: false, goal });
    const gail = (store: Store) => store.get("character", "gail")?.data.referenceAssetIds ?? [];
    beforeEach(async () => {
      const data = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
      await studio.write({ label: "Cast", ops: [{ op: "create", kind: "character", id: "gail", projectId: null, data }] });
    });

    it.each(["before it is sent", "when the studio has it and the answer is lost"])("is marked before she has it, also after a crash %s", async (when) => {
      let isLost = false;
      const first = await tab({
        fetch: async (path, init) => {
          if (path.startsWith("/api/uploads")) {
            if (when === "before it is sent") throw new TypeError("offline");
            const answer = await studio.fetch(path, init);
            if (init?.method !== "PATCH") return answer;
            isLost = true;
            return new Promise(() => undefined);
          }
          return studio.fetch(path, init);
        },
      });
      await add(first);
      if (when !== "before it is sent") await vi.waitFor(() => expect(isLost).toBe(true));
      expect(gail(first)).toEqual([]);
      first.close();
      const second = await tab();
      await vi.waitFor(() => expect(gail(second)).toHaveLength(1));
      await vi.waitFor(() => expect([second.waitingCount, second.uploads.incoming().length]).toEqual([0, 0]));
      const [id] = gail(second);
      expect(second.list("asset")).toHaveLength(1);
      expect(studio.entities.get(id ?? "")?.data).toMatchObject({ name: "gail.png", photoOfPerson: true });
      const at = async (entity: string, label: RegExp) => (await new Api(studio.fetch).history(entity)).find((entry) => label.test(entry.label))?.seq ?? Number.NaN;
      expect(await at(id ?? "", /to look at/)).toBeLessThan(await at("gail", /^Add a file/));
    });

    it.each([true, false])("stays a drawing when the studio had it as one, and this device knew: %s", async (isKnownHere) => {
      const { digest } = await import("../media/digest");
      const sha256 = await digest(png("gail.png"));
      const store = await tab();
      await vi.waitFor(() => expect(store.get("character", "gail")).toBeDefined());
      studio.isSlow = !isKnownHere;
      studio.addMedia("Drawing", "image/png", "gail.png", { id: "drawing", sha256, projectId: null });
      if (isKnownHere) await vi.waitFor(() => expect(store.get("asset", "drawing")).toBeDefined());
      await add(store);
      await vi.waitFor(() => expect(store.uploads.incoming()).toHaveLength(0));
      await vi.waitFor(() => expect(store.waitingCount).toBe(0));
      expect(gail(store)).toEqual(["drawing"]);
      expect(studio.entities.get("drawing")?.data).not.toHaveProperty("photoOfPerson");
    });
  });
});
