// Every way the first review found to lose the director's words, at the store.
import { File as NodeFile } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DataOf, newId } from "../protocol";
import { FakeStudio } from "../test/studio";
import { Api, type Fetch } from "./api";
import { Disk } from "./disk";
import type { Outbox } from "./outbox";
import { Store } from "./store";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const PROJECT = "p1";
const SCENE = "s1";
const BEAT = "b1";
const project = { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
const scene = { order: "a0", title: "The tree", status: "open", action: "", sound: "" };
const beat = { sceneId: SCENE, order: "a0", line: "Hello", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] };

let studio: FakeStudio;
let database: string;
let offline: boolean;
/** Requests that wait here first, by the end of their path. */
let slow: Record<string, Promise<void>>;
const tabs: Store[] = [];

async function tab(): Promise<Store> {
  const line: Fetch = async (path, init) => {
    if (offline) throw new TypeError("offline");
    await Object.entries(slow).find(([end]) => path.endsWith(end))?.[1];
    return studio.fetch(path, init);
  };
  const store = await Store.open({ database, api: new Api(line), pauseMs: 20 });
  tabs.push(store);
  store.start();
  if (!offline) await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  return store;
}

const line = (store: Store) => store.get("beat", BEAT)?.data.line;
const serverLine = () => (studio.entities.get(BEAT)?.data as DataOf<"beat">).line;
const rev = (id: string) => studio.entities.get(id)?.rev ?? 0;
const agent = (text: string) => studio.write({ label: "Punch up", ops: [{ op: "patch", id: BEAT, baseRev: rev(BEAT), patch: { line: text } }] });
const cut = (id = BEAT) => studio.write({ label: "Cut", ops: [{ op: "delete", id, baseRev: rev(id) }] });
const online = () => {
  offline = false;
  window.dispatchEvent(new Event("online"));
};
const settled = (store: Store, held = 0) => vi.waitFor(() => expect(store.waitingCount).toBe(held));

beforeEach(async () => {
  studio = new FakeStudio();
  database = `words-${newId()}`;
  offline = false;
  slow = {};
  localStorage.clear();
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: PROJECT, projectId: null, data: project },
      { op: "create", kind: "scene", id: SCENE, projectId: PROJECT, data: scene },
      { op: "create", kind: "beat", id: BEAT, projectId: PROJECT, data: beat },
    ],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const store of tabs.splice(0)) store.close();
});

describe("1. a kill right after a keystroke", () => {
  it("has the keystroke in the journal before the event ends", async () => {
    const store = await tab();
    await store.saved();
    store.edit("beat", BEAT, "line", "Hello there");
    expect(JSON.stringify({ ...localStorage })).toContain("Hello there");
    // It leaves again once the disk has it.
    await vi.waitFor(() => expect(Object.keys({ ...localStorage }).filter((name) => !name.endsWith(".settings"))).toEqual([]));
  });

  it("sends nothing once the app is closed, not even what it was about to", async () => {
    const store = await tab();
    const before = studio.requests.length;
    // It is written down that a change goes out, and right then the app closes.
    const write = Disk.prototype.write;
    vi.spyOn(Disk.prototype, "write").mockImplementation(async function (this: Disk, batch) {
      await write.call(this, batch);
      if (batch.save?.some(({ asked }) => asked)) store.close();
    });
    store.change("Rename", (tx) => tx.patch("scene", SCENE, { title: "The old tree" }));
    await wait(80);
    expect(studio.requests.slice(before)).not.toContain("POST /api/changes");
    vi.restoreAllMocks();
    // It is still there for the next time.
    await settled(await tab());
    expect(studio.entities.get(SCENE)?.data).toMatchObject({ title: "The old tree" });
  });
});

describe("2. something deleted while he writes in it", () => {
  it("stays on screen for as long as he is in it, with its scene, and keeps every key", async () => {
    const store = await tab();
    const leave = store.pin(BEAT);
    store.edit("beat", BEAT, "line", "Hello w");
    await studio.write({ label: "Cut scene", ops: [BEAT, SCENE].map((id) => ({ op: "delete", id, baseRev: rev(id) })) });
    await vi.waitFor(() => expect(store.replica.serverCopy(SCENE)?.deleted).toBe(true));
    expect(store.list("scene", PROJECT)).toHaveLength(1);
    store.edit("beat", BEAT, "line", "Hello world");
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.gone).toBe(true));
    store.edit("beat", BEAT, "line", "Hello world again");
    expect(line(store)).toBe("Hello world again");
    leave();
    expect(line(store)).toBe("Hello world again");
    await store.bringBack(store.heldEdit(BEAT, "line")?.changeId ?? "");
    await settled(store);
    expect(serverLine()).toBe("Hello world again");
    expect(studio.entities.get(SCENE)?.deleted).toBe(false);
  });

  it.each(["before", "after"])("brings it back when his first words are refused just %s the deletion is found", async (when) => {
    const store = await tab();
    store.pin(BEAT);
    let answer = () => {};
    slow["/changes"] = new Promise((done) => (answer = done));
    store.edit("beat", BEAT, "line", "Hello w");
    await wait(60);
    await cut();
    await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.deleted).toBe(true));
    store.edit("beat", BEAT, "line", "Hello world");
    let found = () => {};
    slow["/history"] = new Promise((done) => (found = done));
    const back = store.bringBack(store.heldEdit(BEAT, "line")?.changeId ?? "");
    for (const next of when === "before" ? [answer, found] : [found, answer]) {
      next();
      await wait(40);
    }
    await back;
    await settled(store);
    expect(serverLine()).toBe("Hello world");
    expect(line(store)).toBe("Hello world");
    expect(studio.entities.get(BEAT)?.deleted).toBe(false);
  });

  it("makes it again when it went in a join that cannot be undone any more", async () => {
    await studio.write({ label: "Add line", ops: [{ op: "create", kind: "beat", id: "b0", projectId: PROJECT, data: { ...beat, order: "Zz", line: "First." } }] });
    const store = await tab();
    store.pin(BEAT);
    await studio.write({
      label: "Join lines",
      ops: [
        { op: "patch", id: "b0", baseRev: rev("b0"), patch: { line: "First. Hello" } },
        { op: "delete", id: BEAT, baseRev: rev(BEAT) },
      ],
    });
    await studio.write({ label: "Punch up", ops: [{ op: "patch", id: "b0", baseRev: rev("b0"), patch: { line: "Better." } }] });
    await vi.waitFor(() => expect(store.get("beat", "b0")?.data.line).toBe("Better."));
    store.edit("beat", BEAT, "line", "Hello world");
    await store.bringBack(store.heldEdit(BEAT, "line")?.changeId ?? "");
    await settled(store);
    const now = [...studio.entities.values()].flatMap((each) => (each.kind === "beat" && !each.deleted ? [each.data] : []));
    expect(now.map((data) => [data.order, data.line])).toEqual([["Zz", "Better."], ["a0", "Hello world"]]);
    expect(store.list("beat", PROJECT)).toHaveLength(2);
    expect(store.lostEdits()).toEqual([]);
    expect(store.notice).toBeNull();
    // It is one step, like any other.
    store.undo();
    await settled(store);
    expect(store.list("beat", PROJECT).map((each) => each.data.line)).toEqual(["Better."]);
  });

  it("makes its scene again too, when that is gone as well", async () => {
    await studio.write({ label: "Add scene", ops: [{ op: "create", kind: "scene", id: "s0", projectId: PROJECT, data: { ...scene, order: "Zz", title: "Before" } }] });
    const store = await tab();
    store.pin(BEAT);
    await studio.write({
      label: "Tidy up",
      ops: [
        { op: "patch", id: "s0", baseRev: rev("s0"), patch: { title: "All of it" } },
        { op: "delete", id: BEAT, baseRev: rev(BEAT) },
        { op: "delete", id: SCENE, baseRev: rev(SCENE) },
      ],
    });
    await studio.write({ label: "Rename", ops: [{ op: "patch", id: "s0", baseRev: rev("s0"), patch: { title: "All" } }] });
    await vi.waitFor(() => expect(store.get("scene", "s0")?.data.title).toBe("All"));
    store.edit("beat", BEAT, "line", "Hello world");
    await store.bringBack(store.heldEdit(BEAT, "line")?.changeId ?? "");
    await settled(store);
    const [made] = store.list("beat", PROJECT);
    expect(made?.data.line).toBe("Hello world");
    expect(store.get("scene", made?.data.sceneId)?.data.title).toBe("The tree");
    expect(studio.entities.get(made?.data.sceneId ?? "")?.deleted).toBe(false);
  });

  it("leaves when he does, if he wrote nothing", async () => {
    const store = await tab();
    const leave = store.pin(BEAT);
    await cut();
    await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.deleted).toBe(true));
    expect(line(store)).toBe("Hello");
    leave();
    expect(store.get("beat", BEAT)).toBeUndefined();
  });

  it("goes at once when he deletes it himself", async () => {
    const store = await tab();
    store.pin(BEAT);
    store.change("Delete line", (tx) => tx.delete(BEAT));
    expect(store.get("beat", BEAT)).toBeUndefined();
    await settled(store);
    expect(store.get("beat", BEAT)).toBeUndefined();
  });
});

describe("3. two bursts that collide with one edit", () => {
  async function collide(): Promise<Store> {
    const store = await tab();
    offline = true;
    store.edit("beat", BEAT, "line", "First");
    await wait(40);
    store.edit("beat", BEAT, "line", "First, second");
    await wait(40);
    await agent("Theirs");
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")).not.toBeNull());
    await wait(40);
    return store;
  }

  it("asks once, about the newest words", async () => {
    const store = await collide();
    expect(store.waitingCount).toBe(1);
    expect(store.heldEdit(BEAT, "line")?.field.yours).toBe("First, second");
    store.edit("beat", BEAT, "line", "First, second, third");
    expect(line(store)).toBe("First, second, third");
    store.resolve(store.heldEdit(BEAT, "line")?.changeId ?? "", "yours");
    expect(line(store)).toBe("First, second, third");
    await settled(store);
    expect(serverLine()).toBe("First, second, third");
  });

  it("takes theirs once, without asking again", async () => {
    const store = await collide();
    store.resolve(store.heldEdit(BEAT, "line")?.changeId ?? "", "theirs");
    expect(line(store)).toBe("Theirs");
    await settled(store);
    expect(serverLine()).toBe("Theirs");
    store.undo();
    expect(line(store)).toBe("First, second");
    await settled(store);
    expect(serverLine()).toBe("First, second");
  });
});

describe("3b. two tabs that wrote different words", () => {
  it("asks about each, and drops neither", async () => {
    const first = await tab();
    const second = await tab();
    offline = true;
    first.edit("beat", BEAT, "line", "From the first");
    second.edit("beat", BEAT, "line", "From the second");
    await agent("Theirs");
    await Promise.all([first.saved(), second.saved()]);
    first.close();
    second.close();
    const store = await tab();
    online();
    // When he answers for both before the studio has his first answer, he also has to choose between his own two.
    const asked: string[] = [];
    while (store.waitingCount > 0) {
      const held = await vi.waitFor(() => store.heldEdit(BEAT, "line") ?? (store.waitingCount === 0 ? null : Promise.reject(new Error("nothing held"))));
      if (!held) break;
      asked.push(String(held.field.yours));
      store.resolve(held.changeId, "yours");
    }
    expect([...new Set(asked)].sort()).toEqual(["From the first", "From the second"]);
    expect(asked.length).toBeLessThanOrEqual(3);
    expect(serverLine()).toBe(asked.at(-1));
  });

  it("does not type over words it took from a tab that closed", async () => {
    const store = await tab();
    offline = true;
    // This is what taking over looks like: words arrive while the caret is on an older text.
    store.edit("beat", BEAT, "line", "Hello from the closed tab");
    await cut();
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.gone).toBe(true));
    store.edit("beat", BEAT, "line", "Hello from here", "Hello");
    const words = store.lostEdits().flatMap((lost) => lost.words);
    expect(words).toEqual(["Hello from the closed tab", "Hello from here"]);
    await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
    await vi.waitFor(() => expect(serverLine()).toBe("Hello from the closed tab"));
    await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
    const again = await vi.waitFor(() => store.heldEdit(BEAT, "line") ?? Promise.reject(new Error("not asked")));
    expect(again.field).toMatchObject({ yours: "Hello from here", theirs: "Hello from the closed tab" });
    store.resolve(again.changeId, "yours");
    await settled(store);
    expect(serverLine()).toBe("Hello from here");
  });
});

it("puts what two closed tabs left in the order he wrote it", async () => {
  const one = await tab();
  const two = await tab();
  offline = true;
  // The older words are the third change of their tab, and the newer ones the first of theirs.
  one.change("Rename", (tx) => tx.patch("scene", SCENE, { title: "A tree" }));
  one.change("Rename", (tx) => tx.patch("scene", SCENE, { title: "The old tree" }));
  one.edit("beat", BEAT, "line", "Older");
  await wait(40);
  two.edit("beat", BEAT, "line", "Newer");
  await wait(40);
  for (const each of [one, two]) {
    await each.saved();
    each.close();
  }
  const next = await Store.open({ database, api: new Api(async () => Promise.reject(new TypeError("offline"))), pauseMs: 20 });
  tabs.push(next);
  expect(line(next)).toBe("Newer");
  expect(next.get("scene", SCENE)?.data.title).toBe("The old tree");
});

it("counts words that joined a refused change by when he wrote them", async () => {
  const one = await tab();
  const two = await tab();
  offline = true;
  one.edit("beat", BEAT, "line", "First");
  await wait(40);
  two.edit("beat", BEAT, "line", "Second");
  await wait(40);
  one.edit("beat", BEAT, "line", "First, and third");
  await wait(40);
  await agent("Better.");
  online();
  await vi.waitFor(() => expect([one, two].map((store) => store.lostEdits().length)).toEqual([1, 1]));
  offline = true;
  for (const each of [one, two]) {
    await each.saved();
    each.close();
  }
  const next = await Store.open({ database, api: new Api(async () => Promise.reject(new TypeError("offline"))), pauseMs: 20 });
  tabs.push(next);
  expect(line(next)).toBe("First, and third");
});

it("still has the studio's newer words after a restart, when they first came with a refusal", async () => {
  const store = await tab();
  offline = true;
  window.dispatchEvent(new Event("offline"));
  await vi.waitFor(() => expect(store.status).toBe("offline"));
  store.edit("beat", BEAT, "line", "Mine");
  await agent("Better.");
  // The refusal gets here first, and the event about the same change after it.
  let events = () => {};
  slow["/events"] = new Promise((done) => (events = done));
  online();
  const held = await vi.waitFor(() => store.heldEdit(BEAT, "line") ?? Promise.reject(new Error("not asked")));
  store.resolve(held.changeId, "theirs");
  events();
  await vi.waitFor(() => expect(store.cursor).toBe(studio.seq));
  expect(line(store)).toBe("Better.");
  await store.saved();
  store.close();
  offline = true;
  const next = await tab();
  expect(line(next)).toBe("Better.");
});

it("gets a fresh copy once, on a device where an older ALM skipped changes", async () => {
  await studio.write({ label: "Add line", ops: [{ op: "create", kind: "beat", id: "b2", projectId: PROJECT, data: { ...beat, order: "a1", line: "Two." } }] });
  const first = await tab();
  await first.saved();
  first.close();
  await agent("Better.");
  await cut("b2");
  // What such a device looks like: past both changes, with neither of them on disk.
  const disk = await Disk.open(database);
  await disk.write({ meta: { cursor: studio.seq, projects: [PROJECT] } });
  offline = true;
  const second = await tab();
  second.edit("scene", SCENE, "title", "Not sent yet");
  expect(line(second)).toBe("Hello");
  online();
  await vi.waitFor(() => expect(line(second)).toBe("Better."));
  expect(second.list("beat", PROJECT).map(({ id }) => id)).toEqual([BEAT]);
  expect(second.get("scene", SCENE)?.data.title).toBe("Not sent yet");
  await settled(second);
  await second.saved();
  second.close();
  // Only once.
  const before = studio.requests.length;
  await tab();
  await wait(60);
  expect(studio.requests.slice(before).filter((each) => each.includes("/api/sync"))).toEqual([]);
});

describe("his words when the device's copies are renewed", () => {
  const png = () => new NodeFile(["park"], "park.png", { type: "image/png" }) as unknown as File;

  /** He writes in a line, somebody deletes it, and he has not said yet what to do with his words. */
  async function holding(): Promise<Store> {
    await studio.write({
      label: "Add lines",
      ops: ["b2", "b3"].map((id, at) => ({ op: "create", kind: "beat", id, projectId: PROJECT, data: { ...beat, order: `a${at + 1}`, line: `Line ${id}` } })),
    });
    const store = await tab();
    await cut();
    await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.deleted).toBe(true));
    // A field that was open when it went.
    store.pin(BEAT);
    return store;
  }

  it("are still there after an upgrade, with a waiting file, and a line deleted next to them goes", async () => {
    const first = await tab();
    const leave = first.pin(BEAT);
    await studio.write({
      label: "Add lines",
      ops: ["b2", "b3"].map((id, at) => ({ op: "create", kind: "beat", id, projectId: PROJECT, data: { ...beat, order: `a${at + 1}`, line: `Line ${id}` } })),
    });
    await vi.waitFor(() => expect(first.list("beat", PROJECT)).toHaveLength(3));
    await cut();
    await vi.waitFor(() => expect(first.replica.serverCopy(BEAT)?.deleted).toBe(true));
    first.edit("beat", BEAT, "line", "Hello, and more");
    offline = true;
    await first.uploads.attach(PROJECT, png(), false);
    leave();
    await first.saved();
    first.close();
    // The older ALM skipped these two and said it had seen them.
    await cut("b2");
    await studio.write({ label: "Punch up", ops: [{ op: "patch", id: "b3", baseRev: rev("b3"), patch: { line: "Better." } }] });
    const disk = await Disk.open(database);
    await disk.write({ meta: { cursor: studio.seq, projects: [PROJECT] } });
    offline = false;
    const second = await tab();
    await vi.waitFor(() => expect(second.get("beat", "b3")?.data.line).toBe("Better."));
    expect(second.get("beat", "b2")).toBeUndefined();
    expect(second.lostEdits().flatMap(({ words }) => words)).toEqual(["Hello, and more"]);
    await vi.waitFor(() => expect(second.list("reference", PROJECT)).toHaveLength(1));
    await second.saved();
    second.close();
    // And after another restart they can still go back.
    const third = await tab();
    await third.bringBack(third.lostEdits()[0]?.changeId ?? "");
    await settled(third);
    expect(serverLine()).toBe("Hello, and more");
  });

  it("get the parts an older ALM did not know and left out, though nothing changed since", async () => {
    await studio.write({ label: "Pause", ops: [{ op: "patch", id: BEAT, baseRev: rev(BEAT), patch: { speaker: "Gail", gapFrames: 12 } }] });
    const first = await tab();
    await first.saved();
    first.close();
    const disk = await Disk.open(database);
    const { entities } = await disk.load();
    const known = entities.find(({ id }) => id === BEAT);
    if (known?.kind !== "beat") throw new Error("The line is not on disk.");
    const { speaker: _, ...thin } = known.data;
    // The same revision, without the field that build had never heard of.
    await disk.write({ reset: true, entities: entities.map((each) => (each.id === BEAT ? { ...known, data: thin } : each)), meta: { cursor: studio.seq, projects: [PROJECT] } });
    const second = await tab();
    await vi.waitFor(() => expect(second.get("beat", BEAT)?.data.speaker).toBe("Gail"));
    await second.saved();
    second.close();
    offline = true;
    const third = await tab();
    expect(third.get("beat", BEAT)?.data.speaker).toBe("Gail");
    // Only that one reading may do this. A thinner copy that turns up later says nothing new.
    third.take([{ ...known, data: thin }]);
    await third.saved();
    third.close();
    const fourth = await tab();
    expect([third, fourth].map((store) => store.get("beat", BEAT)?.data.speaker)).toEqual(["Gail", "Gail"]);
  });

  it("never go back for a moment, whatever he does while the copies are on their way", async () => {
    const first = await tab();
    await first.saved();
    first.close();
    const disk = await Disk.open(database);
    await disk.write({ meta: { cursor: studio.seq, projects: [PROJECT] } });
    // The studio reads the film now, and the answer takes a while.
    let arrive = () => {};
    const late = new Promise<void>((done) => (arrive = done));
    const store = await Store.open({
      database,
      pauseMs: 20,
      api: new Api(async (path, init) => {
        const answer = await studio.fetch(path, init);
        if (path.includes(`project=${PROJECT}`)) await late;
        return answer;
      }),
    });
    tabs.push(store);
    const seen: unknown[] = [];
    store.start();
    await vi.waitFor(() => expect(store.status).toBe("live"));
    await wait(20);
    store.edit("beat", BEAT, "line", "Hello again");
    store.change("Capture", (tx) => tx.create("project", { id: "new", projectId: null, data: { ...project, type: "commercial", stage: "idea", workspace: "studio", aspect: "16:9", title: "Made meanwhile" } }));
    await settled(store);
    store.subscribe(() => seen.push([line(store), store.get("project", "new")?.data.title]));
    arrive();
    await vi.waitFor(() => expect(store.copy).toBeDefined());
    store.edit("beat", BEAT, "line", "Hello again Clarence");
    store.endBurst();
    await settled(store);
    expect(store.lostEdits()).toEqual([]);
    for (const each of seen) expect([["Hello again", "Made meanwhile"], ["Hello again Clarence", "Made meanwhile"]]).toContainEqual(each);
    await store.saved();
    store.close();
    offline = true;
    const next = await tab();
    expect([line(next), next.get("project", "new")?.data.title]).toEqual(["Hello again Clarence", "Made meanwhile"]);
  });

  it("are still there when the studio itself starts over from a backup", async () => {
    const store = await holding();
    store.edit("beat", BEAT, "line", "Hello, and more");
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.gone).toBe(true));
    const old = studio;
    studio = new FakeStudio();
    await studio.write({
      label: "Backup",
      ops: [
        { op: "create", kind: "project", id: PROJECT, projectId: null, data: project },
        { op: "create", kind: "scene", id: SCENE, projectId: PROJECT, data: { ...scene, title: "From the backup" } },
      ],
    });
    expect(studio.seq).toBeLessThan(old.seq);
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.get("scene", SCENE)?.data.title).toBe("From the backup"));
    // This device still had what the backup didn't, so the studio has it again.
    await settled(store, 1);
    expect(["b2", "b3"].map((id) => studio.entities.get(id)?.data)).toMatchObject([{ line: "Line b2" }, { line: "Line b3" }]);
    expect(store.lostEdits().flatMap(({ words }) => words)).toEqual(["Hello, and more"]);
    await store.saved();
    store.close();
    const next = await tab();
    expect(next.lostEdits().flatMap(({ words }) => words)).toEqual(["Hello, and more"]);
  });

  it("are taken when he keeps them, though the backup has an older line than his device", async () => {
    const store = await tab();
    await agent("After the backup.");
    await vi.waitFor(() => expect(line(store)).toBe("After the backup."));
    offline = true;
    store.edit("beat", BEAT, "line", "Mine");
    await agent("Somebody else's.");
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")).not.toBeNull());
    studio = new FakeStudio();
    await studio.write({
      label: "Backup",
      ops: [
        { op: "create", kind: "project", id: PROJECT, projectId: null, data: project },
        { op: "create", kind: "scene", id: SCENE, projectId: PROJECT, data: { ...scene, title: "From the backup" } },
        { op: "create", kind: "beat", id: BEAT, projectId: PROJECT, data: beat },
      ],
    });
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.get("scene", SCENE)?.data.title).toBe("From the backup"));
    expect(line(store)).toBe("Mine");
    // What somebody wrote after the backup is back, and he is still asked about his own.
    await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)).toMatchObject({ rev: 2, data: { line: "Somebody else's." } }));
    // One question and one press, and it is settled. The device used to refuse the studio's own answer.
    store.resolve(store.heldEdit(BEAT, "line")?.changeId ?? "", "yours");
    await settled(store);
    expect([line(store), store.lostEdits()]).toEqual(["Mine", []]);
    expect(serverLine()).toBe("Mine");
    await store.saved();
    store.close();
    offline = true;
    expect(line(await tab())).toBe("Mine");
  });
});

it("brings nothing back beside what took its place, when the page dies and only the journal knew", async () => {
  const store = await tab();
  offline = true;
  window.dispatchEvent(new Event("offline"));
  store.edit("beat", BEAT, "line", "Mine");
  await agent("Theirs");
  online();
  await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")).not.toBeNull());
  offline = true;
  window.dispatchEvent(new Event("offline"));
  await store.saved();
  // From here on nothing gets to the disk.
  vi.spyOn(Disk.prototype, "write").mockImplementation(() => new Promise(() => undefined));
  store.resolve(store.heldEdit(BEAT, "line")?.changeId ?? "", "yours");
  store.edit("beat", BEAT, "line", "Mine, and more", "Mine");
  store.close();
  vi.restoreAllMocks();
  offline = false;
  const next = await tab();
  await settled(next);
  expect([serverLine(), next.lostEdits()]).toEqual(["Mine, and more", []]);
});

it("asks him when an answer got lost, somebody wrote in the line and he typed on without seeing it", async () => {
  const store = await tab();
  store.projectOnScreen = PROJECT;
  // The studio takes his first words, and he never hears it.
  studio.isMute = true;
  store.edit("beat", BEAT, "line", "Mine");
  await vi.waitFor(() => expect(serverLine()).toBe("Mine"));
  await agent("Somebody else's");
  await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.data).toMatchObject({ line: "Somebody else's" }));
  expect(line(store)).toBe("Mine");
  store.edit("beat", BEAT, "line", "Mine, and more", "Mine");
  studio.isMute = false;
  await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.field).toMatchObject({ theirs: "Somebody else's", yours: "Mine, and more" }));
  expect(serverLine()).toBe("Somebody else's");
});

it("does not say a change was taken back when he undid and redid it and the studio did neither", async () => {
  const store = await tab();
  store.projectOnScreen = PROJECT;
  const id = newId();
  await studio.write({ id, label: "Punch up", ops: [{ op: "patch", id: BEAT, baseRev: rev(BEAT), patch: { line: "Punchy" } }] });
  await vi.waitFor(() => expect(line(store)).toBe("Punchy"));
  store.edit("beat", BEAT, "line", "Punchy, by him");
  store.endBurst();
  await settled(store);
  offline = true;
  await store.undoChange(id);
  expect(store.isTakenBack(id)).toBe(true);
  store.redo();
  expect(store.isTakenBack(id)).toBe(false);
  online();
  await settled(store);
  expect(serverLine()).toBe("Punchy, by him");
  expect(store.isTakenBack(id)).toBe(false);
});

it("does not say a change was taken back when the studio would not", async () => {
  const store = await tab();
  store.projectOnScreen = PROJECT;
  const id = newId();
  await studio.write({ id, label: "Punch up", ops: [{ op: "patch", id: BEAT, baseRev: rev(BEAT), patch: { line: "Punchy" } }] });
  await vi.waitFor(() => expect(line(store)).toBe("Punchy"));
  store.edit("beat", BEAT, "line", "Punchy, by him");
  store.endBurst();
  await settled(store);
  await store.undoChange(id);
  expect(store.isTakenBack(id)).toBe(true);
  await settled(store);
  expect(store.notice?.text).toContain("undo left it alone");
  expect(store.isTakenBack(id)).toBe(false);
});

it("keeps that order when he also goes on writing in a change that waits for him", async () => {
  await studio.write({ label: "Add line", ops: [{ op: "create", kind: "beat", id: "b2", projectId: PROJECT, data: { ...beat, order: "a1", line: "Two." } }] });
  const one = await tab();
  const two = await tab();
  const second = (store: Store) => store.get("beat", "b2")?.data.line;
  offline = true;
  one.edit("beat", BEAT, "line", "Hello you");
  await agent("Better.");
  online();
  await vi.waitFor(() => expect(one.heldEdit(BEAT, "line")).not.toBeNull());
  one.edit("beat", "b2", "line", "Two. once");
  await vi.waitFor(() => expect(second(two)).toBe("Two. once"));
  offline = true;
  one.undo();
  expect(second(one)).toBe("Two.");
  await wait(10);
  two.edit("beat", "b2", "line", "Two. once upon a time");
  await wait(10);
  // This makes the waiting change new again, but not the undo behind it.
  one.edit("beat", BEAT, "line", "Hello you there");
  for (const each of [one, two]) {
    await each.saved();
    each.close();
  }
  const next = await Store.open({ database, api: new Api(async () => Promise.reject(new TypeError("offline"))), pauseMs: 20 });
  tabs.push(next);
  expect(second(next)).toBe("Two. once upon a time");
  expect(line(next)).toBe("Hello you there");
});

describe("a change whose answer never came, and older words that wait before it", () => {
  /** One tab joins two lines, and closes before the studio's answer. The other had typed in one of them. */
  async function leaveBoth({ arrives = true, isTried = true } = {}): Promise<void> {
    await studio.write({ label: "Add line", ops: [{ op: "create", kind: "beat", id: "b0", projectId: PROJECT, data: { ...beat, order: "Zz", line: "First." } }] });
    const own = async (answers: (path: string, init?: RequestInit) => Promise<Response>) => {
      const store = await Store.open({ database, api: new Api(answers), pauseMs: 20 });
      tabs.push(store);
      store.start();
      await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
      return store;
    };
    const isChange = (path: string) => path === "/api/changes";
    const typing = await own((path, init) => (isChange(path) ? Promise.reject(new TypeError("dropped")) : studio.fetch(path, init)));
    const joining = await own(async (path, init) => {
      if (isChange(path) && !arrives) return new Promise<Response>(() => undefined);
      const answer = await studio.fetch(path, init);
      return isChange(path) ? new Promise<Response>(() => undefined) : answer;
    });
    // With another change before them, his words were never even tried.
    if (!isTried) typing.change("Name", (tx) => tx.patch("scene", SCENE, { title: "The old tree" }));
    typing.edit("beat", BEAT, "line", "Hello, and more");
    await wait(40);
    joining.change("Join lines", (tx) => {
      tx.patch("beat", "b0", { line: "First. Hello" });
      tx.delete(BEAT);
    });
    joining.edit("beat", "b0", "line", "First. Hello again");
    await vi.waitFor(() => expect(studio.entities.get(BEAT)?.deleted).toBe(arrives));
    await wait(40);
    for (const each of [typing, joining]) {
      await each.saved();
      each.close();
    }
  }
  const alive = () => [...studio.entities.values()].flatMap((each) => (each.kind === "beat" && !each.deleted ? [each.data.line] : [])).sort();

  it("are asked about once, and one press settles it", async () => {
    await leaveBoth();
    const store = await tab();
    const lost = await vi.waitFor(() => store.lostEdits()[0] ?? Promise.reject(new Error("not asked")));
    expect(lost).toMatchObject({ why: "deleted", words: ["Hello, and more"] });
    // What he did after the join does not wait for his answer.
    await vi.waitFor(() => expect(alive()).toEqual(["First. Hello again"]));
    await store.bringBack(lost.changeId);
    await settled(store);
    expect(store.lostEdits()).toEqual([]);
    expect(alive()).toEqual(["First. Hello again", "Hello, and more"]);
  });

  it.each([true, false])("lose nothing when the studio never got that change, and are asked about once (they were tried: %s)", async (isTried) => {
    await leaveBoth({ arrives: false, isTried });
    const store = await tab();
    let questions = 0;
    for (; store.waitingCount > 0; questions += 1) {
      const lost = await vi.waitFor(() => store.lostEdits()[0] ?? (store.waitingCount === 0 ? null : Promise.reject(new Error("stuck"))));
      if (!lost) break;
      expect(store.lostEdits()).toHaveLength(1);
      if (lost.why === "deleted") await store.bringBack(lost.changeId);
      else store.resolve(lost.changeId, "yours");
      await wait(60);
    }
    expect(questions).toBe(1);
    const ever = await Promise.all([...studio.entities.keys()].map((id) => store.api.history(id)));
    for (const words of ["Hello, and more", "First. Hello again"]) expect(JSON.stringify(ever)).toContain(words);
    expect(alive()).toContain("First. Hello again");
  });

  it("are settled with one press on a device that got stuck before ALM marked what it sent", async () => {
    await leaveBoth();
    const disk = await Disk.open(database);
    const unmarked = (await disk.outbox()).map(({ asked: _, ...each }) => ({ ...each, version: each.version + 1 }));
    expect(unmarked).toHaveLength(3);
    await disk.write({ save: unmarked });
    const store = await tab();
    const lost = await vi.waitFor(() => store.lostEdits()[0] ?? Promise.reject(new Error("not asked")));
    await wait(40);
    // This is the knot: the join waits for the question, and the question is about the join.
    expect(store.waitingCount).toBe(3);
    await store.bringBack(lost.changeId);
    await settled(store);
    expect(store.lostEdits()).toEqual([]);
    expect(alive()).toEqual(["First. Hello again", "Hello, and more"]);
  });
});

it("sends what two tabs had sent without an answer in the order they sent it", async () => {
  const hang = () => new Promise<Response>(() => undefined);
  let answer = () => {};
  const answered = new Promise<void>((done) => (answer = done));
  const own = async (change: (body: string) => Promise<Response>) => {
    const api = new Api((path, init) => (path === "/api/changes" ? change(String(init?.body)) : studio.fetch(path, init)));
    const store = await Store.open({ database, api, pauseMs: 20 });
    tabs.push(store);
    store.start();
    await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
    return store;
  };
  // Its second change is made early and sent late, because the first one has no answer yet.
  const one = await own(async (body) => {
    if (!body.includes("First")) return hang();
    await answered;
    return studio.fetch("/api/changes", { method: "POST", headers: { "X-ALM": "1" }, body });
  });
  const two = await own(hang);
  one.change("First", (tx) => tx.patch("scene", SCENE, { action: "First" }));
  await wait(10);
  one.change("Early", (tx) => tx.patch("scene", SCENE, { sound: "Early" }));
  await wait(10);
  two.change("Late", (tx) => tx.patch("beat", BEAT, { action: "Late" }));
  await wait(40);
  answer();
  await vi.waitFor(() => expect(one.waitingCount).toBe(1));
  await wait(40);
  for (const each of [one, two]) {
    await each.saved();
    each.close();
  }
  const store = await tab();
  await settled(store);
  const labels = [...(await store.api.history(SCENE)), ...(await store.api.history(BEAT))].sort((a, b) => a.seq - b.seq).map(({ label }) => label);
  expect(labels.filter((label) => label !== "Seed")).toEqual(["First", "Late", "Early"]);
});

describe("one press on Put it back", () => {
  async function lose(): Promise<Store> {
    const store = await tab();
    store.pin(BEAT);
    await cut();
    await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.deleted).toBe(true));
    store.edit("beat", BEAT, "line", "Hello, and more");
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.gone).toBe(true));
    return store;
  }
  const press = async (store: Store) => {
    await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
    await settled(store);
    expect(store.lostEdits()).toEqual([]);
  };

  it("is one undo, however often he presses and however many of his edits wait for that line", async () => {
    await studio.write({ label: "Add line", ops: [{ op: "create", kind: "beat", id: "b0", projectId: PROJECT, data: { ...beat, order: "Zz", line: "First." } }] });
    const store = await lose();
    // Somebody else's tab would leave a second edit of the same line, on the older words.
    store.edit("beat", BEAT, "line", "Hello from the other tab", "Hello");
    store.endBurst();
    await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(2));
    const before = studio.requests.length;
    await Promise.all([...store.lostEdits(), ...store.lostEdits()].map(({ changeId }) => store.bringBack(changeId)));
    await vi.waitFor(() => expect(studio.entities.get(BEAT)?.deleted).toBe(false));
    await wait(60);
    expect(studio.requests.slice(before).filter((each) => each.endsWith("/revert"))).toHaveLength(1);
    // The two say different things, so that is still for him to choose. Nothing else is open.
    for (const lost of store.lostEdits()) expect(lost.why).toBe("changed");
    if (store.lostEdits()[0]) store.resolve(store.lostEdits()[0]?.changeId ?? "", "yours");
    await settled(store);
    expect(store.lostEdits()).toEqual([]);
    const words = JSON.stringify(await store.api.history(BEAT));
    for (const each of ["Hello, and more", "Hello from the other tab"]) expect(words).toContain(each);
  });

  it("makes the line again when the studio has never heard of it", async () => {
    const store = await lose();
    studio = new FakeStudio();
    await studio.write({
      label: "Another studio",
      ops: [
        { op: "create", kind: "project", id: PROJECT, projectId: null, data: project },
        { op: "create", kind: "scene", id: SCENE, projectId: PROJECT, data: scene },
      ],
    });
    await press(store);
    expect([...studio.entities.values()].flatMap((each) => (each.kind === "beat" ? [each.data.line] : []))).toEqual(["Hello, and more"]);
  });

  it("keeps his words waiting when the studio can't be asked, whether the line is dead or the studio is broken", async () => {
    const store = await lose();
    const { fetch } = studio;
    const say = vi.spyOn(store, "say");
    const broken = async () => new Response("{}", { status: 500 });
    const dead = async () => Promise.reject(new TypeError("offline"));
    for (const answer of [broken, dead]) {
      studio.fetch = (path, init) => (path.endsWith("/history") ? answer() : fetch(path, init));
      await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
      expect(say).toHaveBeenLastCalledWith("The studio could not be reached. Your words are still here.");
      expect(store.lostEdits()).toMatchObject([{ why: "deleted", words: ["Hello, and more"] }]);
    }
    expect(say).toHaveBeenCalledTimes(2);
    studio.fetch = fetch;
    await press(store);
    expect(line(store)).toBe("Hello, and more");
  });

  it("uses the line that is there when somebody brought it back meanwhile", async () => {
    const store = await lose();
    const [deletion] = await store.api.history(BEAT);
    // The device does not hear of it, because it is on its way back for as long as this takes.
    const { fetch } = studio;
    studio.fetch = (path, init) => (/\/api\/(events|sync)/.test(path) ? Promise.reject(new TypeError("offline")) : fetch(path, init));
    window.dispatchEvent(new Event("offline"));
    await vi.waitFor(() => expect(store.status).toBe("offline"));
    await studio.fetch(`/api/changes/${deletion?.changeId}/revert`, { method: "POST", headers: { "X-ALM": "1" }, body: JSON.stringify({ id: newId() }) });
    expect(studio.entities.get(BEAT)?.deleted).toBe(false);
    await press(store);
    expect([...studio.entities.values()].flatMap((each) => (each.kind === "beat" && !each.deleted ? [[each.id, each.data.line]] : []))).toEqual([[BEAT, "Hello, and more"]]);
  });
});

describe("words in a line that an unsent change made", () => {
  /** Offline, he cuts his line in two and goes on writing in the new one. */
  async function split(store: Store): Promise<string> {
    offline = true;
    let next = "";
    store.change("Split line", (tx) => {
      tx.patch("beat", BEAT, { line: "Hel" });
      next = tx.create("beat", { projectId: PROJECT, data: { ...beat, advance: { type: "auto" }, order: "a1", line: "lo" } });
    });
    store.edit("beat", next, "line", "lo and more");
    await wait(40);
    return next;
  }
  const alive = () => [...studio.entities.values()].flatMap((each) => (each.kind === "beat" && !each.deleted ? [each.data.line] : []));

  it("go after it when it has to wait for its other line to come back", async () => {
    const store = await tab();
    await split(store);
    await cut();
    online();
    const lost = await vi.waitFor(() => store.lostEdits()[0] ?? Promise.reject(new Error("not asked")));
    expect(lost.why).toBe("deleted");
    await store.bringBack(lost.changeId);
    await settled(store);
    expect(alive()).toEqual(["Hel", "lo and more"]);
  });

  it("stay when he takes the other version of the line it was cut from", async () => {
    const store = await tab();
    const next = await split(store);
    await agent("Better.");
    online();
    const held = await vi.waitFor(() => store.heldEdit(BEAT, "line") ?? Promise.reject(new Error("not asked")));
    store.resolve(held.changeId, "theirs");
    expect(store.get("beat", next)?.data.line).toBe("lo and more");
    await settled(store);
    expect(alive()).toEqual(["Better.", "lo and more"]);
    // What he turned down comes back, without making the same line twice.
    store.undo();
    await settled(store);
    expect(alive()).toEqual(["Hel", "lo and more"]);
    expect(store.lostEdits()).toEqual([]);
  });

  it("go when he takes it all back, and nothing waits for ever", async () => {
    const store = await tab();
    await split(store);
    await agent("Better.");
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")).not.toBeNull());
    store.undo();
    store.undo();
    await settled(store);
    expect(alive()).toEqual(["Better."]);
    expect(store.lostEdits()).toEqual([]);
  });

  it("wait for as long as the change that makes the line waits", async () => {
    const store = await tab();
    offline = true;
    store.edit("beat", BEAT, "line", "Hello you");
    await wait(40);
    let next = "";
    store.change("Join lines", (tx) => {
      next = tx.create("beat", { projectId: PROJECT, data: { ...beat, advance: { type: "auto" }, order: "a1", line: "And hello you" } });
      tx.delete(BEAT);
    });
    store.change("Join again", (tx) => tx.patch("beat", next, { line: "And hello you too" }));
    await agent("Better.");
    online();
    const lost = await vi.waitFor(() => store.lostEdits()[0] ?? Promise.reject(new Error("not asked")));
    await wait(40);
    expect(store.lostEdits()).toHaveLength(1);
    store.resolve(lost.changeId, "yours");
    await settled(store);
    expect(alive()).toEqual(["And hello you too"]);
  });

  it.each(["his own join that never left", "the crew's join"])("do not go round for ever when he undid %s", async (whose) => {
    await studio.write({ label: "Add line", ops: [{ op: "create", kind: "beat", id: "b0", projectId: PROJECT, data: { ...beat, order: "Zz", line: "First." } }] });
    const store = await tab();
    store.projectOnScreen = PROJECT;
    const isHis = whose.startsWith("his");
    if (isHis) offline = true;
    else {
      let answer = () => {};
      slow["/changes"] = new Promise((done) => (answer = done));
      setTimeout(answer, 150);
    }
    store.edit("beat", BEAT, "line", "Hello you");
    await wait(40);
    if (isHis) {
      store.change("Join lines", (tx) => {
        tx.patch("beat", "b0", { line: "First. Hello you" });
        tx.delete(BEAT);
      });
      await cut();
    } else {
      const ops = [{ op: "patch" as const, id: "b0", baseRev: rev("b0"), patch: { line: "First. Hello" } }, { op: "delete" as const, id: BEAT, baseRev: rev(BEAT) }];
      await studio.write({ label: "Join lines", ops });
      await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.deleted).toBe(true));
    }
    store.undo();
    const before = studio.requests.length;
    online();
    await wait(300);
    expect(studio.requests.slice(before).filter((each) => each.startsWith("POST")).length).toBeLessThan(6);
    while (store.waitingCount > 0) {
      const lost = await vi.waitFor(() => store.lostEdits()[0] ?? (store.waitingCount === 0 ? null : Promise.reject(new Error("not asked"))));
      if (lost) await store.bringBack(lost.changeId);
      await wait(20);
    }
    expect(alive().sort()).toEqual(["First.", "Hello you"]);
  });

  it("stay when he joined two of its lines, and only one of them was ever sent", async () => {
    const store = await tab();
    const next = await split(store);
    let last = "";
    store.change("Add line", (tx) => {
      last = tx.create("beat", { projectId: PROJECT, data: { ...beat, advance: { type: "auto" }, order: "a2", line: "The end" } });
      tx.patch("beat", BEAT, { line: "He" });
    });
    store.change("Join lines", (tx) => {
      tx.patch("beat", next, { line: "lo and more The end" });
      tx.delete(last);
    });
    await agent("Better.");
    online();
    for (let asked = 0; asked < 4 && store.waitingCount > 0; asked += 1) {
      const lost = await vi.waitFor(() => store.lostEdits()[0] ?? (store.waitingCount === 0 ? null : Promise.reject(new Error("stuck"))));
      if (lost) store.resolve(lost.changeId, "theirs");
      await wait(40);
    }
    await settled(store);
    expect(alive()).toEqual(["Better.", "lo and more The end"]);
  });
});

it("sends a change again, under the same id, when the studio never answers", async () => {
  const sent: string[] = [];
  let deaf = false;
  // The studio hears the change and does it. Only its answer is lost, as when a laptop changes networks.
  const line: Fetch = async (path, init) => {
    const answer = await studio.fetch(path, init);
    if (init?.method !== "POST") return answer;
    sent.push(JSON.parse(String(init.body)).id);
    if (!deaf) return answer;
    deaf = false;
    return new Promise((_, fail) => init.signal?.addEventListener("abort", () => fail(init.signal?.reason)));
  };
  const store = await Store.open({ database, api: new Api(line, 100), pauseMs: 20 });
  tabs.push(store);
  store.start();
  await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  deaf = true;
  store.edit("beat", BEAT, "line", "Hello you");
  store.endBurst();
  store.edit("scene", SCENE, "title", "The old tree");
  await vi.waitFor(() => expect(store.waitingCount).toBe(0), 5000);
  expect(sent).toHaveLength(3);
  expect(sent[1]).toBe(sent[0]);
  expect(serverLine()).toBe("Hello you");
  expect(studio.entities.get(SCENE)?.data).toMatchObject({ title: "The old tree" });
  expect(await store.api.history(BEAT)).toHaveLength(2);
});

describe("4. a device with no room", () => {
  const full = () => new DOMException("full", "QuotaExceededError");

  it("says so when nothing on the device has the words", async () => {
    const store = await tab();
    await store.saved();
    expect(store.durable).toBe(true);
    offline = true;
    vi.spyOn(Disk.prototype, "write").mockRejectedValue(full());
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw full();
    });
    store.edit("beat", BEAT, "line", "Homeless");
    await vi.waitFor(() => expect(store.durable).toBe(false));
  });

  it("keeps the journal until IndexedDB really has it", async () => {
    offline = true;
    vi.spyOn(Disk.prototype, "write").mockRejectedValue(full());
    const first = await tab();
    first.replica.accept([...studio.entities.values()]);
    first.edit("beat", BEAT, "line", "Only in the journal");
    await first.saved();
    expect(first.durable).toBe(true);
    first.close();
    // It opens while the device is still full, and closes again.
    (await tab()).close();
    vi.restoreAllMocks();
    offline = false;
    await settled(await tab());
    expect(serverLine()).toBe("Only in the journal");
  });

  it("writes all of a batch or none of it", async () => {
    const disk = await Disk.open(`half-${newId()}`);
    const [project, scene] = [...studio.entities.values()];
    if (!project || !scene) throw new Error("the studio was not seeded");
    const broken = { ...scene, data: { ...scene.data, title: () => "a function cannot be stored" } } as unknown as typeof scene;
    await expect(disk.write({ entities: [project, broken], meta: { cursor: 9, projects: [] } })).rejects.toThrow();
    expect(await disk.load()).toMatchObject({ entities: [], meta: null });
    disk.close();
  });

  it("never has a moment with neither the old change nor the new one on disk", async () => {
    const store = await tab();
    offline = true;
    store.edit("beat", BEAT, "line", "Hello you");
    await agent("Better.");
    online();
    const held = await vi.waitFor(() => store.heldEdit(BEAT, "line") ?? Promise.reject(new Error("not asked")));
    await store.saved();
    const write = vi.spyOn(Disk.prototype, "write");
    offline = true;
    store.resolve(held.changeId, "yours");
    await store.saved();
    const batch = write.mock.calls.map(([each]) => each).find(({ remove }) => remove?.includes(held.changeId));
    expect(batch?.save?.map(({ ops }) => ops[0])).toMatchObject([{ patch: { line: "Hello you" } }]);
  });

  it("leaves one journal behind, however often it opens while the disk is full", async () => {
    vi.spyOn(Disk.prototype, "write").mockRejectedValue(full());
    const first = await tab();
    offline = true;
    first.edit("beat", BEAT, "line", "Only in the journal");
    first.close();
    for (let reload = 0; reload < 4; reload += 1) {
      const next = await Store.open({ database, api: new Api(async () => Promise.reject(new TypeError("offline"))), pauseMs: 20 });
      tabs.push(next);
      await wait(20);
      expect(next.waitingCount).toBe(1);
      next.close();
    }
    const journals = Object.keys({ ...localStorage }).filter((name) => name.startsWith("alm.journal."));
    expect(journals).toHaveLength(1);
    expect(localStorage.getItem(journals[0] ?? "")).toContain("Only in the journal");
  });

  it("sends once what the studio took while the disk was full", async () => {
    const store = await tab();
    const write = vi.spyOn(Disk.prototype, "write").mockRejectedValue(full());
    store.edit("beat", BEAT, "line", "Sent");
    await settled(store);
    write.mockRestore();
    store.close();
    await settled(await tab());
    const history = await new Api(studio.fetch).history(BEAT);
    expect(history.filter((entry) => entry.after?.line === "Sent")).toHaveLength(1);
  });
});

describe("5. Cmd+Z during a collision", () => {
  it("shows theirs, and redo brings his words back", async () => {
    const store = await tab();
    offline = true;
    store.edit("beat", BEAT, "line", "Mine");
    await agent("Theirs");
    await wait(40);
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")).not.toBeNull());
    store.undo();
    expect(line(store)).toBe("Theirs");
    expect(store.waitingCount).toBe(0);
    store.redo();
    expect(line(store)).toBe("Mine");
    await settled(store);
    expect(serverLine()).toBe("Mine");
  });

  it("takes back his words and not the crew's, whichever arrived last", async () => {
    const store = await tab();
    store.projectOnScreen = PROJECT;
    offline = true;
    store.edit("beat", BEAT, "line", "Mine");
    await wait(40);
    await agent("Theirs");
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")).not.toBeNull());
    await wait(60);
    expect(store.undo()?.mine).toBe(true);
    expect(line(store)).toBe("Theirs");
    expect(store.undo()?.author.name).toBe("Crew");
    expect(line(store)).toBe("Hello");
  });

  it("sends what was waiting behind the words he took back", async () => {
    const store = await tab();
    store.projectOnScreen = PROJECT;
    await agent("Theirs");
    await vi.waitFor(() => expect(line(store)).toBe("Theirs"));
    // Typed on the older text, so it is held at once and no retry is waiting to hide the mistake.
    store.edit("beat", BEAT, "line", "Mine", "Hello");
    store.change("Set the scene", (tx) => tx.patch("beat", BEAT, { line: "Mine, set", action: "She waves." }));
    expect(store.waitingCount).toBe(2);
    // The crew writes once more, so Cmd+Z is about the collision and not about his latest step.
    await agent("Theirs again");
    await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.data).toMatchObject({ line: "Theirs again" }));
    expect(store.undo()?.label).toBe("Edit line");
    // Nothing else happens. The other words have to go, and collide, by themselves.
    await vi.waitFor(() => expect(store.lostEdits()[0]?.words).toContain("Mine, set"));
  });

  it("has nothing to redo once he types on in a held line", async () => {
    const store = await tab();
    offline = true;
    store.edit("beat", BEAT, "line", "One");
    await wait(40);
    store.edit("beat", BEAT, "line", "One two");
    store.undo();
    await agent("Theirs");
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.field.yours).toBe("One"));
    store.edit("beat", BEAT, "line", "One three");
    expect(store.redo()).toBeNull();
    expect(line(store)).toBe("One three");
    expect(store.heldEdit(BEAT, "line")?.field.yours).toBe("One three");
  });

  it("does not ask about words he had already undone", async () => {
    const store = await tab();
    offline = true;
    store.edit("beat", BEAT, "line", "Mine");
    store.undo();
    await agent("Theirs");
    online();
    await settled(store);
    expect(line(store)).toBe("Theirs");
    expect(store.notice).toBeNull();
    store.redo();
    expect(line(store)).toBe("Mine");
    await settled(store);
    expect(serverLine()).toBe("Mine");
  });
});

describe("6. words the studio refuses", () => {
  const idea = (title: string) => ({ ...project, title, idea: "A dog runs a call center", fps: -1 }) as DataOf<"project">;

  it("keeps a refused idea, with the reason, until he sends it or lets it go", async () => {
    const store = await tab();
    let id = "";
    store.change("Capture an idea", (tx) => {
      id = tx.create("project", { projectId: null, data: idea("A dog") });
    });
    await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
    const [lost] = store.lostEdits();
    expect(lost?.words).toContain("A dog runs a call center");
    expect(lost?.message).toBeTruthy();
    expect(store.get("project", id)?.data.idea).toBe("A dog runs a call center");
    store.edit("project", id, "title", "A better dog");
    expect(store.get("project", id)?.data.title).toBe("A better dog");
    await store.saved();
    store.close();
    expect((await tab()).lostEdits()[0]?.words).toContain("A better dog");
  });

  it("brings a refused idea back after Cmd+Z", async () => {
    const store = await tab();
    let id = "";
    store.change("Capture an idea", (tx) => {
      id = tx.create("project", { projectId: null, data: idea("A dog") });
    });
    await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
    store.undo();
    expect(store.get("project", id)).toBeUndefined();
    expect(store.waitingCount).toBe(0);
    store.redo();
    expect(store.get("project", id)?.data.idea).toBe("A dog runs a call center");
    store.resolve((await vi.waitFor(() => store.lostEdits()[0] ?? Promise.reject())).changeId, "theirs");
    expect(store.waitingCount).toBe(0);
    store.undo();
    expect(store.get("project", id)?.data.idea).toBe("A dog runs a call center");
  });

  it("keeps alternates it refuses", async () => {
    const store = await tab();
    store.change("Approve", (tx) => tx.patch("scene", SCENE, { status: "approved" }));
    const author = { type: "owner", name: "Director" } as const;
    store.change("Add an alternate", (tx) => tx.patch("beat", BEAT, { alternates: [{ id: "x", text: "Howdy", author }] }));
    await vi.waitFor(() => expect(store.lostEdits()[0]?.words).toContain("Howdy"));
  });

  it("keeps an end card that collided, and any other words, whatever their field is called", async () => {
    const brand = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [{ text: "Old" }], sonicAssetIds: [] };
    await studio.write({ label: "Brand", ops: [{ op: "create", kind: "brand", id: "kit", projectId: null, data: brand }] });
    const store = await tab();
    await vi.waitFor(() => expect(store.get("brand", "kit")).toBeDefined());
    offline = true;
    store.change("Add an end card", (tx) => tx.patch("brand", "kit", { endCards: [{ text: "Old" }, { text: "Call your friend." }] }));
    await studio.write({ label: "Edit", ops: [{ op: "patch", id: "kit", baseRev: 1, patch: { endCards: [{ text: "Theirs" }] } }] });
    online();
    await vi.waitFor(() => expect(store.lostEdits()[0]?.words).toContain("Call your friend."));
  });

  it("does not hold a move that has no words in it", async () => {
    const store = await tab();
    offline = true;
    store.change("Move line", (tx) => tx.patch("beat", BEAT, { order: "a5" }));
    await studio.write({ label: "Move", ops: [{ op: "patch", id: BEAT, baseRev: 1, patch: { order: "a9" } }] });
    online();
    await settled(store);
    expect(store.notice?.text).toContain("Move line");
    expect(store.get("beat", BEAT)?.data.order).toBe("a9");
  });
});

it("deletes no words that he hadn't seen, behind an edit whose answer never came", async () => {
  const store = await tab();
  studio.isMute = true;
  store.edit("beat", BEAT, "line", "Hello there");
  await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.rev).toBe(2));
  await agent("Hello there, says somebody else");
  await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.rev).toBe(3));
  // His own words are still on his screen.
  expect(line(store)).toBe("Hello there");
  store.change("Cut a line", (tx) => tx.delete(BEAT));
  studio.isMute = false;
  await settled(store);
  expect(studio.entities.get(BEAT)?.deleted).toBe(false);
  expect(line(store)).toBe("Hello there, says somebody else");
  expect(store.notice?.text).toContain("still here");
});

it("keeps the order of what he did when the page dies before the disk hears what is gone", async () => {
  offline = true;
  const store = await tab();
  const seeded = studio.entities.get(BEAT);
  const film = studio.entities.get(PROJECT);
  if (!seeded || !film) throw new Error("There is no line.");
  store.take([film, seeded], { projects: [PROJECT] });
  store.change("Write", (tx) => tx.patch("beat", BEAT, { line: "Not this" }));
  store.undo();
  await store.saved();
  const write = Disk.prototype.write;
  vi.spyOn(Disk.prototype, "write").mockImplementation(() => new Promise(() => undefined));
  // As when the two of them came to nothing.
  const outbox = Reflect.get(store, "outbox") as Outbox;
  for (const each of outbox.waiting.toReversed()) outbox.remove(each);
  store.change("Write", (tx) => tx.patch("beat", BEAT, { line: "But this" }));
  store.close();
  vi.mocked(Disk.prototype.write).mockImplementation(write);
  const next = await tab();
  expect(line(next)).toBe("But this");
  online();
  await settled(next);
  expect(serverLine()).toBe("But this");
});

it("asks him about what is there now, not about what was there when it began", async () => {
  const store = await tab();
  offline = true;
  window.dispatchEvent(new Event("offline"));
  store.edit("beat", BEAT, "line", "Mine");
  await agent("Theirs");
  online();
  await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.field).toMatchObject({ yours: "Mine", theirs: "Theirs" }));
  await agent("Theirs, and more");
  await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.field).toMatchObject({ yours: "Mine", theirs: "Theirs, and more" }));
  expect(store.lostEdits()).toMatchObject([{ words: ["Mine"], theirs: "Theirs, and more" }]);
  // Also after a restart.
  await store.saved();
  store.close();
  const next = await tab();
  expect(next.lostEdits()).toMatchObject([{ theirs: "Theirs, and more" }]);
  next.resolve(next.lostEdits()[0]?.changeId ?? "", "yours");
  await settled(next);
  expect(serverLine()).toBe("Mine");
});
