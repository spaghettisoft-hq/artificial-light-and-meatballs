// The studio comes back from a backup that is older than this device. Nothing he did may go without a word.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DataOf, type Entity, type Mix, newId, type ScenePrevis, type Section } from "../protocol";
import { FakeStudio } from "../test/studio";
import { Api } from "./api";
import { Disk } from "./disk";
import { clash } from "./recovery";
import { Store } from "./store";

const PROJECT = "p1";
const SCENE = "s1";
const BEAT = "b1";
const CUT = "c1";
const project = { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
const scene = { order: "a0", title: "The tree", status: "open", action: "", sound: "" } as const;
const beat = { sceneId: SCENE, order: "a0", line: "Hello", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } as const;
const card = (id: string, title: string): Section => ({ id, type: "card", frames: 48, template: "title", text: { title } });
const mix: Mix = { tracks: [], scores: [], duckDb: -12, targetLufs: -16 };
const cut = { name: "Cut 01", number: 1, status: "draft", basis: {}, format: { width: 1920, height: 1080, fps: 24 }, sections: [card("a", "One"), card("b", "Two")], mix };

let studio: FakeStudio;
let database: string;
let isOffline: boolean;
/** The backup. Everything after it is lost when the studio comes back. */
let backup: number;
const tabs: Store[] = [];

async function tab(name = database): Promise<Store> {
  const api = new Api((path, init) => (isOffline ? Promise.reject(new TypeError("offline")) : studio.fetch(path, init)));
  const store = await Store.open({ database: name, api, pauseMs: 20 });
  tabs.push(store);
  store.start();
  if (!isOffline) await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  return store;
}

const line = (id = BEAT) => (studio.entities.get(id)?.data as DataOf<"beat"> | undefined)?.line;
const rev = (id: string) => studio.entities.get(id)?.rev ?? 0;
const settled = (store: Store) => vi.waitFor(() => expect([store.waitingCount, store.epoch]).toEqual([0, studio.epoch]));
const caughtUp = (store: Store) => vi.waitFor(() => expect(store.cursor).toBe(studio.seq));
const writes = (text: string, id = BEAT) => studio.write({ label: "Punch up", ops: [{ op: "patch", id, baseRev: rev(id), patch: { line: text } }] });
const online = () => {
  isOffline = false;
  window.dispatchEvent(new Event("online"));
};
const goesOffline = async (store: Store) => {
  isOffline = true;
  window.dispatchEvent(new Event("offline"));
  await vi.waitFor(() => expect(store.status).toBe("offline"));
};
const comesBack = () => {
  studio.restore(backup);
  window.dispatchEvent(new Event("online"));
};
/** The page dies right now. What had not reached the disk never does. */
const leaveAsItIs = async (store: Store) => {
  store.close();
  await new Promise((done) => setTimeout(done, 20));
};
const leave = async (store: Store) => {
  await store.saved();
  store.close();
};

beforeEach(async () => {
  studio = new FakeStudio();
  database = `recovery-${newId()}`;
  isOffline = false;
  localStorage.clear();
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: PROJECT, projectId: null, data: project },
      { op: "create", kind: "scene", id: SCENE, projectId: PROJECT, data: scene },
      { op: "create", kind: "beat", id: BEAT, projectId: PROJECT, data: beat },
      { op: "create", kind: "beat", id: "b2", projectId: PROJECT, data: { ...beat, order: "a1", line: "Second" } },
      { op: "create", kind: "cut", id: CUT, projectId: PROJECT, data: cut },
    ],
  });
  backup = studio.seq;
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const store of tabs.splice(0)) store.close();
});

describe("what this device had and the backup didn't", () => {
  it("is in the studio again: edits, new things and what went", async () => {
    const store = await tab();
    store.edit("beat", BEAT, "line", "After the backup");
    store.change("New scene", (tx) => {
      tx.create("scene", { id: "s2", projectId: PROJECT, data: { ...scene, order: "a1", title: "The river" } });
      tx.create("beat", { id: "b3", projectId: PROJECT, data: { ...beat, sceneId: "s2", alternates: [], line: "Cold." } });
    });
    store.change("Cut a line", (tx) => tx.delete("b2"));
    store.change("Approve", (tx) => tx.patch("scene", SCENE, { status: "approved" }));
    await settled(store);
    comesBack();
    expect(line()).toBe("Hello");
    await settled(store);
    expect([line(), line("b3"), studio.entities.get("b2")?.deleted]).toEqual(["After the backup", "Cold.", true]);
    expect(studio.entities.get(SCENE)?.data).toMatchObject({ status: "approved" });
    expect(store.list("scene", PROJECT).map(({ data }) => data.title)).toEqual(["The tree", "The river"]);
    expect(store.lostEdits()).toEqual([]);
    // All of it went as one change.
    expect(studio.seq).toBe(backup + 1);
  });

  it("comes back together with what he hadn't sent, also in the field he is typing in", async () => {
    const store = await tab();
    store.edit("beat", BEAT, "line", "Kept");
    await settled(store);
    await goesOffline(store);
    const seen: (string | undefined)[] = [];
    store.subscribe(() => seen.push(store.get("beat", BEAT)?.data.line));
    store.edit("beat", BEAT, "line", "Kept, and more", "Kept");
    store.change("Rename", (tx) => tx.patch("scene", SCENE, { title: "The old tree" }));
    studio.restore(backup);
    online();
    store.edit("beat", BEAT, "line", "Kept, and more of it", "Kept, and more");
    await settled(store);
    expect(line()).toBe("Kept, and more of it");
    expect(studio.entities.get(SCENE)?.data).toMatchObject({ title: "The old tree" });
    // His words never jumped back on the screen.
    expect([...new Set(seen)]).toEqual(["Kept, and more", "Kept, and more of it"]);
  });

  it("takes back nothing that this device had never heard of", async () => {
    const store = await tab();
    await caughtUp(store);
    await goesOffline(store);
    await writes("The crew wrote this after he left");
    backup = studio.seq;
    studio.restore(backup);
    online();
    await settled(store);
    expect(line()).toBe("The crew wrote this after he left");
    expect(store.get("beat", BEAT)?.data.line).toBe("The crew wrote this after he left");
    expect(studio.seq).toBe(backup);
  });

  it("asks him when somebody has written there since, and shows both", async () => {
    const store = await tab();
    store.edit("beat", BEAT, "line", "Mine");
    store.edit("beat", "b2", "line", "Also mine");
    await settled(store);
    await goesOffline(store);
    studio.restore(backup);
    await writes("Somebody else's");
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.field).toMatchObject({ theirs: "Somebody else's", yours: "Mine" }));
    // Only that one waits for him.
    await vi.waitFor(() => expect(line("b2")).toBe("Also mine"));
    expect(line()).toBe("Somebody else's");
    store.resolve(store.lostEdits()[0]?.changeId ?? "", "yours");
    await settled(store);
    expect(line()).toBe("Mine");
  });

  it("puts a cut together that both sides worked on", async () => {
    const store = await tab();
    const text = () => (studio.entities.get(CUT)?.data as DataOf<"cut">).sections.map((each) => (each.type === "card" ? each.text.title : ""));
    store.change("Write a card", (tx) => tx.patch("cut", CUT, { sections: [card("a", "Mine"), card("b", "Two")] }));
    await settled(store);
    await goesOffline(store);
    studio.restore(backup);
    await studio.write({ label: "Write a card", ops: [{ op: "patch", id: CUT, baseRev: rev(CUT), patch: { sections: [card("a", "One"), card("b", "Theirs")] } }] });
    online();
    await settled(store);
    expect(text()).toEqual(["Mine", "Theirs"]);
  });

  it("keeps what the studio won't take, says why, and lets the rest through", async () => {
    const store = await tab();
    store.change("Two lines", (tx) => {
      tx.patch("beat", "b2", { line: "Fine" });
      tx.create("scene", { id: "s2", projectId: PROJECT, data: { ...scene, order: "a1", title: "The river" } });
    });
    store.edit("beat", BEAT, "line", "Not in an approved scene");
    await settled(store);
    await goesOffline(store);
    studio.restore(backup);
    await studio.write({ label: "Approve", ops: [{ op: "patch", id: SCENE, baseRev: rev(SCENE), patch: { status: "approved" } }] });
    online();
    await vi.waitFor(() => expect(store.lostEdits().flatMap(({ words }) => words).sort()).toEqual(["Fine", "Not in an approved scene"]));
    expect(store.lostEdits()[0]?.message).toContain("approved");
    expect(studio.entities.get("s2")?.data).toMatchObject({ title: "The river" });
    // Still there after a restart.
    await leave(store);
    expect((await tab()).lostEdits()).toHaveLength(2);
  });

  it("goes out once from two devices that had the same", async () => {
    const [one, two] = [await tab(), await tab(`other-${newId()}`)];
    one.edit("beat", BEAT, "line", "On both");
    await settled(one);
    await caughtUp(two);
    comesBack();
    await Promise.all([settled(one), settled(two)]);
    expect([line(), rev(BEAT)]).toEqual(["On both", 2]);
    expect(studio.seq).toBe(backup + 1);
  });

  it("asks nobody about what two devices were both told, whatever each did on top of it", async () => {
    const [one, two] = [await tab(), await tab(`other-${newId()}`)];
    const add = (id: string, text: string) => one.change("Add a line", (tx) => tx.create("beat", { id, projectId: PROJECT, data: { ...beat, alternates: [], order: id, line: text } }));
    add("n1", "The same on both");
    add("n2", "Older");
    await settled(one);
    await caughtUp(two);
    isOffline = true;
    window.dispatchEvent(new Event("offline"));
    await vi.waitFor(() => expect([one.status, two.status]).toEqual(["offline", "offline"]));
    one.edit("beat", "n2", "line", "Newer");
    two.edit("beat", BEAT, "line", "Never sent");
    studio.restore(backup);
    online();
    await Promise.all([settled(one), settled(two)]);
    expect([line("n1"), line("n2"), line()]).toEqual(["The same on both", "Newer", "Never sent"]);
  });

  it("asks him when another device brought back an older or a newer version of a line", async () => {
    const other = `other-${newId()}`;
    const [one, two] = [await tab(), await tab(other)];
    one.change("Add a line", (tx) => tx.create("beat", { id: "n1", projectId: PROJECT, data: { ...beat, alternates: [], line: "Older" } }));
    await settled(one);
    await caughtUp(two);
    await leave(two);
    one.edit("beat", "n1", "line", "Newer");
    await settled(one);
    await goesOffline(one);
    studio.restore(backup);
    isOffline = false;
    const back = await tab(other);
    await settled(back);
    expect(line("n1")).toBe("Older");
    online();
    await vi.waitFor(() => expect(one.lostEdits()).toMatchObject([{ words: ["Newer"], theirs: "Older", why: "changed" }]));
    one.resolve(one.lostEdits()[0]?.changeId ?? "", "yours");
    await settled(one);
    expect(line("n1")).toBe("Newer");
  });

  it("still asks him about words that he had not seen when he wrote his", async () => {
    const store = await tab();
    store.edit("beat", BEAT, "line", "Mine");
    // It gets here while he is still typing, so his go over it only once he has said so.
    await writes("Somebody else's");
    await vi.waitFor(() => expect(store.replica.serverCopy(BEAT)?.rev).toBe(2));
    await goesOffline(store);
    studio.restore(backup);
    online();
    await vi.waitFor(() => expect(store.heldEdit(BEAT, "line")?.field).toMatchObject({ theirs: "Somebody else's", yours: "Mine" }));
    await vi.waitFor(() => expect(line()).toBe("Somebody else's"));
  });

  it("puts a cut together whichever version of one card he chooses", async () => {
    for (const choice of ["yours", "theirs"] as const) {
      const store = await tab(`cut-${newId()}`);
      const text = () => (studio.entities.get(CUT)?.data as DataOf<"cut">).sections.map((each) => (each.type === "card" ? each.text.title : ""));
      store.change("Write", (tx) => tx.patch("cut", CUT, { sections: [card("a", "Mine"), card("b", "Mine too")] }));
      await settled(store);
      await goesOffline(store);
      studio.restore(backup);
      await studio.write({ label: "Write", ops: [{ op: "patch", id: CUT, baseRev: rev(CUT), patch: { sections: [card("a", "Theirs"), card("b", "Two"), card("c", "New")] } }] });
      online();
      await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
      expect(text()).toEqual(["Theirs", "Two", "New"]);
      store.resolve(store.lostEdits()[0]?.changeId ?? "", choice);
      await settled(store);
      expect(text()).toEqual([choice === "yours" ? "Mine" : "Theirs", "Mine too", "New"]);
      store.close();
    }
  });

  it("puts a shot in 3D together and leaves the words to him, when both sides changed a scene", async () => {
    const shot = (lens: number, more: Partial<ScenePrevis> = {}): ScenePrevis => ({ mode: "previs-3d", spec: { version: 1, shot: { width: 640, height: 360, fps: 24, frames: 48, framing: { lens } }, assets: [] }, ...more });
    const mine = { title: "My tree", action: "I wrote this.", previs: shot(50) };
    // The shot: the other device turned it too, or only had it filmed, or never touched it.
    for (const [theirs, kept] of [[shot(85), { yours: shot(50), theirs: shot(85) }], [shot(24, { assetId: "clip" }), { yours: shot(50, { assetId: "clip" }), theirs: shot(50, { assetId: "clip" }) }], [shot(24), { yours: shot(50), theirs: shot(50) }]] as const) {
      for (const choice of ["yours", "theirs"] as const) {
        await studio.write({ label: "In 3D", ops: [{ op: "patch", id: SCENE, baseRev: rev(SCENE), patch: { title: "The tree", action: "", sound: "", previs: shot(24) } }] });
        backup = studio.seq;
        const database = `one-${newId()}`;
        const before = await tab(database);
        before.change("Mine", (tx) => tx.patch("scene", SCENE, { ...mine, sound: "Wind" }));
        await settled(before);
        await leave(before);
        studio.restore(backup);
        // His other device only knows the studio as it came back.
        const other = await tab(`two-${newId()}`);
        other.change("Theirs", (tx) => tx.patch("scene", SCENE, { title: "Their tree", action: "They wrote this.", previs: theirs }));
        await settled(other);
        const store = await tab(database);
        await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
        store.resolve(store.lostEdits()[0]?.changeId ?? "", choice);
        await settled(store);
        const words = choice === "yours" ? { title: mine.title, action: mine.action } : { title: "Their tree", action: "They wrote this." };
        // Nobody else touched the sound, so nobody is asked and it is his.
        const wanted = { ...words, sound: "Wind", previs: kept[choice] };
        expect(studio.entities.get(SCENE)?.data).toMatchObject(wanted);
        await vi.waitFor(() => expect(other.get("scene", SCENE)?.data).toMatchObject(wanted));
        expect([store.lostEdits(), other.lostEdits()]).toEqual([[], []]);
        for (const one of [store, other]) one.close();
      }
    }
  });

  it("honors theirs on a post-backup scene clash with previs", async () => {
    const shot = (lens: number): ScenePrevis => ({ mode: "previs-3d", spec: { version: 1, shot: { width: 640, height: 360, fps: 24, frames: 48, framing: { lens } }, assets: [] } });
    for (const choice of ["yours", "theirs"] as const) {
      backup = studio.seq;
      const fresh = newId();
      const dbA = `clash-a-${newId()}`;
      const dbB = `clash-b-${newId()}`;
      const a = await tab(dbA);
      const b = await tab(dbB);
      a.change("Add scene", (tx) => tx.create("scene", { id: fresh, projectId: PROJECT, data: { ...scene, order: "a9", title: "Fresh", previs: shot(24) } }));
      await settled(a);
      await vi.waitFor(() => expect(b.get("scene", fresh)).toBeDefined());
      // Both devices go away with different edits after the backup, and the scene wasn't in the backup.
      await leave(a);
      await leave(b);
      studio.restore(backup);
      // Device A comes back first and edits the restored scene.
      const aBack = await tab(dbA);
      await vi.waitFor(() => expect(studio.entities.get(fresh)).toBeDefined());
      aBack.change("Theirs", (tx) => tx.patch("scene", fresh, { title: "Theirs", previs: shot(85) }));
      await settled(aBack);
      // Device B still has its own copy from before the restore, so recovery creates a clash with no common base.
      const bBack = await tab(dbB);
      await vi.waitFor(() => expect(bBack.lostEdits()).toHaveLength(1));
      bBack.resolve(bBack.lostEdits()[0]?.changeId ?? "", choice);
      await settled(bBack);
      const wanted = choice === "yours" ? { title: "Fresh", previs: shot(24) } : { title: "Theirs", previs: shot(85) };
      expect(studio.entities.get(fresh)?.data).toMatchObject(wanted);
      expect(bBack.lostEdits()).toEqual([]);
      for (const one of [aBack, bBack]) one.close();
    }
  });

  it("brings back a line whose deletion was undone after the backup", async () => {
    await studio.write({ label: "Cut", ops: [{ op: "delete", id: "b2", baseRev: 1 }] });
    backup = studio.seq;
    const store = await tab();
    await store.undoChange([...(await store.api.history("b2"))][0]?.changeId ?? "");
    await vi.waitFor(() => expect(store.get("beat", "b2")?.data.line).toBe("Second"));
    store.edit("beat", "b2", "line", "Second again");
    await settled(store);
    comesBack();
    expect(studio.entities.get("b2")?.deleted).toBe(true);
    await settled(store);
    expect([studio.entities.get("b2")?.deleted, line("b2")]).toEqual([false, "Second again"]);
  });

  it("can still be undone, though the studio forgot the change", async () => {
    const store = await tab();
    store.change("Rename", (tx) => tx.patch("scene", SCENE, { title: "The old tree" }));
    await settled(store);
    comesBack();
    await settled(store);
    store.undo();
    await settled(store);
    expect(studio.entities.get(SCENE)?.data).toMatchObject({ title: "The tree" });
  });
});

it("puts what he does on a cut before he hears of it together with the card of somebody else", async () => {
  const [one, two] = [await tab(), await tab(`other-${newId()}`)];
  const write = (store: Store, at: number, title: string) =>
    store.change("Write a card", (tx) => {
      const { sections = [] } = store.get("cut", CUT)?.data ?? {};
      tx.patch("cut", CUT, { sections: sections.map((each, index) => (index === at && each.type === "card" ? card(each.id, title) : each)) });
    });
  const text = () => (studio.entities.get(CUT)?.data as DataOf<"cut">).sections.map((each) => (each.type === "card" ? each.text.title : ""));
  write(one, 0, "First");
  await settled(one);
  write(two, 1, "Theirs");
  await settled(two);
  await caughtUp(one);
  isOffline = true;
  window.dispatchEvent(new Event("offline"));
  await vi.waitFor(() => expect([one.status, two.status]).toEqual(["offline", "offline"]));
  // Two steps on top of each other, and neither of them went out.
  one.undo();
  write(one, 0, "Mine");
  studio.restore(backup);
  online();
  await Promise.all([settled(one), settled(two)]);
  expect(text()).toEqual(["Mine", "Theirs"]);
});

it("keeps an edit behind the one that he still has to decide about, also through another recovery", async () => {
  const store = await tab();
  store.edit("beat", BEAT, "line", "Mine");
  await settled(store);
  await goesOffline(store);
  studio.restore(backup);
  await writes("Theirs");
  online();
  await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
  store.change("Write on", (tx) => tx.patch("beat", BEAT, { line: "Mine, and more" }));
  await goesOffline(store);
  studio.restore(backup);
  online();
  await vi.waitFor(() => expect(store.epoch).toBe(2));
  expect(store.get("beat", BEAT)?.data.line).toBe("Mine, and more");
  await vi.waitFor(() => expect(line()).toBe("Theirs"));
  store.resolve(store.lostEdits()[0]?.changeId ?? "", "yours");
  await settled(store);
  expect(line()).toBe("Mine, and more");
});

it("brings a line back with Cmd+Shift+Z that he had undone while the studio was away", async () => {
  const store = await tab();
  store.change("Add a line", (tx) => tx.create("beat", { id: "n1", projectId: PROJECT, data: { ...beat, alternates: [], order: "b", line: "New" } }));
  await settled(store);
  await goesOffline(store);
  store.undo();
  studio.restore(backup);
  online();
  await settled(store);
  expect(studio.entities.get("n1")?.deleted ?? true).toBe(true);
  store.redo();
  await settled(store);
  const lines = [...studio.entities.values()].flatMap((one) => (one.kind === "beat" && !one.deleted ? [one.data.line] : []));
  expect(lines).toContain("New");
  expect(store.lostEdits()).toEqual([]);
});

it("takes only his own card back with Cmd+Z, when somebody worked on another one", async () => {
  const [one, two] = [await tab(), await tab(`other-${newId()}`)];
  const write = (store: Store, at: number, title: string) =>
    store.change("Write a card", (tx) => {
      const { sections = [] } = store.get("cut", CUT)?.data ?? {};
      tx.patch("cut", CUT, { sections: sections.map((each, index) => (index === at && each.type === "card" ? card(each.id, title) : each)) });
    });
  const text = () => (studio.entities.get(CUT)?.data as DataOf<"cut">).sections.map((each) => (each.type === "card" ? each.text.title : ""));
  write(one, 0, "Mine");
  await settled(one);
  await caughtUp(two);
  write(two, 1, "Theirs");
  await settled(two);
  await caughtUp(one);
  comesBack();
  await Promise.all([settled(one), settled(two)]);
  expect(text()).toEqual(["Mine", "Theirs"]);
  one.undo();
  await settled(one);
  expect(text()).toEqual(["One", "Theirs"]);
  one.redo();
  await settled(one);
  expect(text()).toEqual(["Mine", "Theirs"]);
});

it("hears of it after a restart, when the studio has as many changes as before", async () => {
  const first = await tab();
  first.edit("beat", BEAT, "line", "Mine");
  await settled(first);
  await caughtUp(first);
  await leave(first);
  studio.restore(backup);
  while (studio.seq < backup + 3) await writes(`Second ${studio.seq}`, "b2");
  const store = await tab();
  await settled(store);
  expect(line()).toBe("Mine");
  expect(line("b2")).toBe(store.get("beat", "b2")?.data.line);
});

describe("a crash of the page while it compares", () => {
  /** Leaves it with only these writes on its disk, as when the power goes between two of them. */
  async function crashes(which: "nothing" | "what goes out"): Promise<void> {
    const store = await tab();
    store.edit("beat", BEAT, "line", "Mine");
    await settled(store);
    await caughtUp(store);
    await store.saved();
    const write = Disk.prototype.write;
    vi.spyOn(Disk.prototype, "write").mockImplementation(function (this: Disk, batch) {
      const isOut = !batch.reset && which !== "nothing";
      if (studio.epoch === 0 || isOut) return write.call(this, batch);
      return new Promise(() => undefined);
    });
    comesBack();
    await vi.waitFor(() => expect(store.waitingCount).toBe(1));
    await new Promise((done) => setTimeout(done, 100));
    // Nothing goes out before the copies here are those of the studio it goes to.
    expect(line()).toBe("Hello");
    if (which === "nothing") localStorage.clear();
    store.close();
    vi.restoreAllMocks();
  }

  it.each(["nothing", "what goes out"] as const)("finds all of it again with %s on the disk, and sends it once", async (which) => {
    await crashes(which);
    const store = await tab();
    await settled(store);
    expect([line(), rev(BEAT), studio.seq]).toEqual(["Mine", 2, backup + 1]);
  });
});

describe("the director", () => {
  it("is told once on every page, and one of them is enough to say that it is fine", async () => {
    const [one, two] = [await tab(), await tab(`other-${newId()}`)];
    expect(one.recovery).toBeNull();
    comesBack();
    await Promise.all([settled(one), settled(two)]);
    await vi.waitFor(() => expect([one.recovery?.epoch, two.recovery?.epoch]).toEqual([1, 1]));
    await one.acknowledgeRecovery();
    await vi.waitFor(() => expect([one.recovery, two.recovery]).toEqual([null, null]));
    expect(studio.recovery).toBeNull();
  });

  it("is still told after a reload", async () => {
    const first = await tab();
    comesBack();
    await settled(first);
    await leave(first);
    const next = await tab();
    await vi.waitFor(() => expect(next.recovery?.epoch).toBe(1));
  });
});

it("takes nothing of a studio that it never knew, and says so", async () => {
  await leave(await tab());
  studio = new FakeStudio();
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "project", id: "p9", projectId: null, data: { ...project, title: "Another" } }] });
  studio.seq = 0;
  const api = new Api(studio.fetch);
  const store = await Store.open({ database, api, pauseMs: 20 });
  tabs.push(store);
  store.start();
  await vi.waitFor(() => expect(store.list("project").map(({ data }) => data.title)).toEqual(["Another"]));
  expect(studio.entities.has(PROJECT)).toBe(false);
  expect(store.notice?.text).toContain("another studio");
});

describe("something that somebody deleted", () => {
  const add = (store: Store, id: string, text: string) => store.change("Add a line", (tx) => tx.create("beat", { id, projectId: PROJECT, data: { ...beat, alternates: [], order: "b", line: text } }));
  const asks = (store: Store, words: string) => vi.waitFor(() => expect(store.lostEdits()).toMatchObject([{ words: [words], why: "deleted" }]));
  /** A page whose typing only goes out when it is told to. */
  const slowTab = async () => {
    const store = await Store.open({ database, api: new Api(studio.fetch), pauseMs: 600_000 });
    tabs.push(store);
    store.start();
    await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
    return store;
  };

  it.each(["yours", "theirs"] as const)("on another device, after that brought it back, is asked about: %s", async (choice) => {
    const other = `other-${newId()}`;
    const [one, two] = [await tab(), await tab(other)];
    add(one, "n1", "On both");
    await settled(one);
    await caughtUp(two);
    await leave(two);
    await goesOffline(one);
    one.edit("beat", "n1", "line", "On both, and more");
    studio.restore(backup);
    isOffline = false;
    const back = await tab(other);
    await settled(back);
    back.change("Cut a line", (tx) => tx.delete("n1"));
    await settled(back);
    expect(studio.entities.get("n1")?.deleted).toBe(true);
    online();
    await asks(one, "On both, and more");
    // It is still there after a restart.
    await leave(one);
    const again = await tab();
    await asks(again, "On both, and more");
    const changeId = again.lostEdits()[0]?.changeId ?? "";
    if (choice === "yours") await again.bringBack(changeId);
    else again.resolve(changeId, "theirs");
    await settled(again);
    expect([studio.entities.get("n1")?.deleted, again.get("beat", "n1")?.data.line]).toEqual(choice === "yours" ? [false, "On both, and more"] : [true, undefined]);
    expect(again.lostEdits()).toEqual([]);
  });

  it("holds all of his words against it, and never says that there is nothing", () => {
    const entity = studio.entities.get(BEAT);
    if (!entity) throw new Error("There is no line.");
    const gone = { ...entity, deleted: true, rev: 4 };
    const held = clash({ id: BEAT, data: { ...beat, alternates: [], line: "Hello, and more" } }, gone);
    expect(held).toMatchObject({ state: "held", held: { fields: [{ id: BEAT, field: "deleted", theirs: true }] }, ops: [{ op: "patch", baseRev: 4, patch: { line: "Hello, and more" } }] });
    // The same words as there. They are his all the same.
    expect(clash(entity, gone)).toMatchObject({ state: "held", ops: [{ patch: { line: "Hello" } }] });
    expect(clash(entity, entity)).toBeNull();
  });

  it.each(["b2", "n1"])("while he wrote in it is asked about, though the studio forgot the deletion, or all of it: %s", async (id) => {
    if (id === "n1") await studio.write({ label: "Add a line", ops: [{ op: "create", kind: "beat", id, projectId: PROJECT, data: { ...beat, line: "Second" } }] });
    const store = await slowTab();
    store.edit("beat", id, "line", "Second, and mine");
    await studio.write({ label: "Cut a line", ops: [{ op: "delete", id, baseRev: rev(id) }] });
    await vi.waitFor(() => expect(store.replica.serverCopy(id)?.deleted).toBe(true));
    comesBack();
    await asks(store, "Second, and mine");
    await vi.waitFor(() => expect(store.epoch).toBe(1));
    await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
    await settled(store);
    expect([studio.entities.get(id)?.deleted, line(id)]).toEqual([false, "Second, and mine"]);
  });

  it("while he wrote in it is still asked about when the page dies halfway through", async () => {
    const store = await slowTab();
    store.edit("beat", "b2", "line", "Second, and mine");
    await studio.write({ label: "Cut a line", ops: [{ op: "delete", id: "b2", baseRev: rev("b2") }] });
    await vi.waitFor(() => expect(store.replica.serverCopy("b2")?.deleted).toBe(true));
    await store.saved();
    const write = Disk.prototype.write;
    vi.spyOn(Disk.prototype, "write").mockImplementation(function (this: Disk, batch) {
      return batch.reset ? new Promise(() => undefined) : write.call(this, batch);
    });
    comesBack();
    // What goes out again is written down, and the copies are still the old ones.
    await vi.waitFor(() => expect(store.waitingCount).toBe(2));
    await leaveAsItIs(store);
    vi.restoreAllMocks();
    await asks(await tab(), "Second, and mine");
  });

  it("once more since is asked about, and nothing else of that change is taken back", async () => {
    await studio.write({ id: "first-cut", label: "Cut a line", ops: [{ op: "delete", id: "b2", baseRev: 1 }] });
    backup = studio.seq;
    const store = await tab();
    await store.undoChange("first-cut");
    await vi.waitFor(() => expect(store.get("beat", "b2")?.data.line).toBe("Second"));
    await settled(store);
    await goesOffline(store);
    studio.restore(backup);
    // Another device brings it back, and then goes on in one step.
    await studio.fetch("/api/changes/first-cut/revert", { method: "POST", headers: { "X-ALM": "1" }, body: JSON.stringify({ id: newId() }) });
    await studio.write({ label: "Tidy up", ops: [{ op: "patch", id: BEAT, baseRev: 1, patch: { line: "Theirs" } }, { op: "delete", id: "b2", baseRev: rev("b2") }] });
    online();
    await asks(store, "Second");
    expect([line(), studio.entities.get("b2")?.deleted]).toEqual(["Theirs", true]);
    await store.bringBack(store.lostEdits()[0]?.changeId ?? "");
    await settled(store);
    expect(studio.entities.get("b2")?.deleted).toBe(false);
  });

  it("takes no words along that he hadn't seen when he deleted it", async () => {
    const store = await tab();
    const other = await tab(`other-${newId()}`);
    add(store, "n1", "Mine");
    await settled(store);
    await caughtUp(other);
    // The page can't write down that the deletion goes out, so it doesn't.
    const write = Disk.prototype.write;
    vi.spyOn(Disk.prototype, "write").mockImplementation(function (this: Disk, batch) {
      return batch.save?.some(({ label }) => label === "Cut a line") ? new Promise(() => undefined) : write.call(this, batch);
    });
    store.change("Cut a line", (tx) => tx.delete("n1"));
    other.edit("beat", "n1", "line", "Mine, and theirs");
    await vi.waitFor(() => expect(store.replica.serverCopy("n1")?.rev).toBe(2));
    vi.restoreAllMocks();
    await leaveAsItIs(store);
    studio.restore(backup);
    const again = await tab();
    await vi.waitFor(() => expect(line("n1")).toBe("Mine, and theirs"));
    await vi.waitFor(() => expect(again.epoch).toBe(1));
    await vi.waitFor(() => expect(again.lostEdits()).toMatchObject([{ alsoGoes: ["Mine, and theirs"] }]));
    expect(studio.entities.get("n1")?.deleted).toBe(false);
  });

  it("and that he had back before he went on in it is there again, but not what he took back", async () => {
    await studio.write({ label: "Add a line", ops: [{ op: "create", kind: "beat", id: "n1", projectId: PROJECT, data: { ...beat, line: "New" } }] });
    const store = await tab();
    await goesOffline(store);
    store.change("Cut a line", (tx) => tx.delete("n1"));
    store.undo();
    store.change("Write", (tx) => tx.patch("beat", "n1", { line: "New, and mine" }));
    store.change("Write", (tx) => tx.patch("beat", "b2", { line: "Not this" }));
    store.undo();
    await store.saved();
    // Both went meanwhile, and the studio forgot only one of them.
    await studio.write({ label: "Cut lines", ops: ["b2", "n1"].map((id) => ({ op: "delete" as const, id, baseRev: 1 })) });
    const gone = (id: string) => ({ ...(studio.entities.get(id) as Entity) });
    store.replica.accept([gone("b2"), gone("n1")]);
    studio.restore(backup);
    online();
    await settled(store);
    expect([line("n1"), studio.entities.get("b2")?.deleted]).toEqual(["New, and mine", true]);
    expect(store.lostEdits()).toEqual([]);
  });

  it("and that this device has no copy of leaves his words, and they can still go in when it is back", async () => {
    const store = await tab();
    const write = Disk.prototype.write;
    vi.spyOn(Disk.prototype, "write").mockImplementation(function (this: Disk, batch) {
      return batch.entities ? new Promise(() => undefined) : write.call(this, batch);
    });
    await studio.write({ label: "Add a line", ops: [{ op: "create", kind: "beat", id: "n1", projectId: PROJECT, data: { ...beat, line: "New" } }] });
    await vi.waitFor(() => expect(store.get("beat", "n1")?.data.line).toBe("New"));
    isOffline = true;
    // He let go of it for a moment.
    store.change("Cut a line", (tx) => tx.delete("n1"));
    store.undo();
    store.edit("beat", "n1", "line", "New, and mine");
    await leaveAsItIs(store);
    vi.restoreAllMocks();
    studio.restore(backup);
    isOffline = false;
    const again = await tab();
    await vi.waitFor(() => expect(again.lostEdits()).toMatchObject([{ id: "n1", entity: undefined, words: ["New, and mine"], why: "refused" }]));
    await studio.write({ label: "Bring it back", ops: [{ op: "create", kind: "beat", id: "n1", projectId: PROJECT, data: { ...beat, line: "New" } }] });
    await vi.waitFor(() => expect(again.get("beat", "n1")).toBeDefined());
    // Somebody wrote in it before he tries again, and he was only told that it was gone.
    await writes("New, and theirs", "n1");
    await vi.waitFor(() => expect(again.replica.serverCopy("n1")?.rev).toBe(2));
    again.resolve(again.lostEdits()[0]?.changeId ?? "", "yours");
    await vi.waitFor(() => expect(again.lostEdits()).toMatchObject([{ words: ["New, and mine"], theirs: "New, and theirs", why: "changed" }]));
    again.resolve(again.lostEdits()[0]?.changeId ?? "", "yours");
    await settled(again);
    expect(line("n1")).toBe("New, and mine");
  });
});

it("shows what is there in every question, also when the one before it was about the same line", async () => {
  const store = await tab();
  await goesOffline(store);
  store.edit("beat", BEAT, "line", "Mine");
  await writes("Theirs");
  online();
  await vi.waitFor(() => expect(store.lostEdits()).toMatchObject([{ words: ["Mine"], theirs: "Theirs" }]));
  await goesOffline(store);
  studio.restore(backup);
  await writes("Theirs, and more");
  online();
  // Neither what the studio had told it nor what he wrote fits onto that.
  await vi.waitFor(() => expect(store.lostEdits().map(({ words, theirs }) => [words[0], theirs])).toEqual([["Theirs", "Theirs, and more"], ["Mine", "Theirs, and more"]]));
});

it("asks him when the studio comes back twice, and what it had once told him meets something newer", async () => {
  const store = await tab();
  const text = () => (studio.entities.get(CUT)?.data as DataOf<"cut">).sections.map((each) => (each.type === "card" ? each.text.title : ""));
  store.change("Write a card", (tx) => tx.patch("cut", CUT, { sections: [card("a", "Told"), card("b", "Two")] }));
  await settled(store);
  await goesOffline(store);
  studio.restore(backup);
  await studio.write({ label: "Write a card", ops: [{ op: "patch", id: CUT, baseRev: rev(CUT), patch: { sections: [card("a", "Newer"), card("b", "Two")] } }] });
  // It has read all of that, and then it dies again before anything goes out.
  let isBack = false;
  const { send } = Api.prototype;
  vi.spyOn(Api.prototype, "send").mockImplementation(function (this: Api, change) {
    return isBack ? send.call(this, change) : Promise.resolve({ kind: "retry" });
  });
  online();
  await vi.waitFor(() => expect([store.epoch, store.waitingCount]).toEqual([1, 1]));
  isBack = true;
  studio.restore(studio.seq);
  online();
  await vi.waitFor(() => expect(store.epoch).toBe(2));
  await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
  expect(text()).toEqual(["Newer", "Two"]);
});

it("keeps what others wrote in a line of his whose answer never came", async () => {
  const store = await tab();
  studio.isMute = true;
  store.change("Add a line", (tx) => tx.create("beat", { id: "n1", projectId: PROJECT, data: { ...beat, alternates: [], line: "Mine" } }));
  await vi.waitFor(() => expect(store.replica.serverCopy("n1")?.rev).toBe(1));
  backup = studio.seq;
  await writes("Mine, and theirs", "n1");
  await vi.waitFor(() => expect(store.replica.serverCopy("n1")?.rev).toBe(2));
  studio.isMute = false;
  comesBack();
  await settled(store);
  expect(line("n1")).toBe("Mine, and theirs");
});

it("takes nothing of others back with a Cmd+Z in the moment before their copies are here", async () => {
  const store = await tab();
  const text = () => (studio.entities.get(CUT)?.data as DataOf<"cut">).sections.map((each) => (each.type === "card" ? each.text.title : ""));
  const title = (mine: string) => store.change("Write a card", (tx) => tx.patch("cut", CUT, { sections: [card("a", mine), card("b", "Two")] }));
  for (const each of ["1", "2", "3"]) {
    title(each);
    await settled(store);
  }
  await goesOffline(store);
  title("4");
  studio.restore(backup);
  await studio.write({ label: "Write a card", ops: [{ op: "patch", id: CUT, baseRev: rev(CUT), patch: { sections: [card("a", "One"), card("b", "Theirs")] } }] });
  await store.saved();
  let goOn = () => {};
  const isSlow = new Promise<void>((done) => (goOn = done));
  const write = Disk.prototype.write;
  vi.spyOn(Disk.prototype, "write").mockImplementation(async function (this: Disk, batch) {
    await isSlow;
    return write.call(this, batch);
  });
  online();
  await vi.waitFor(() => expect(store.recovery?.epoch).toBe(1));
  await new Promise((done) => setTimeout(done, 50));
  store.change("Write a card", (tx) => tx.patch("cut", CUT, { sections: [card("a", "5"), card("b", "Two")] }));
  store.undo();
  goOn();
  await settled(store);
  expect(text()).toEqual(["4", "Theirs"]);
});
