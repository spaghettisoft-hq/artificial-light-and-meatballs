// What a device holds and does while it gets its one fresh copy. Nothing he wrote may go or jump back.
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DataOf, newId } from "../protocol";
import { FakeStudio } from "../test/studio";
import { Api } from "./api";
import { Store } from "./store";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const PROJECT = "p1";
const SCENE = "s1";
const BEAT = "b1";
const film = { type: "commercial" as const, title: "The Window", stage: "board" as const, workspace: "studio" as const, fps: 24, aspect: "16:9" as const, archived: false };
const scene = { order: "a0", title: "The tree", status: "open", action: "", sound: "" };
const beat = { sceneId: SCENE, order: "a0", line: "Hello", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] };

let studio: FakeStudio;
let database: string;
let isOffline: boolean;
const tabs: Store[] = [];

/** A line to the studio. Answers about a project are as old as when they were asked for, and `late` ms on the way. */
async function open({ late = 0, events = 0 }: { late?: number; events?: number | "never" } = {}): Promise<Store> {
  const api = new Api(async (path, init) => {
    if (isOffline || (events === "never" && path.includes("/api/events"))) throw new TypeError("offline");
    if (path.includes("/api/events")) await wait(Number(events));
    const answer = await studio.fetch(path, init);
    if (path.includes("/api/sync") && path.includes("project")) await wait(late);
    return answer;
  });
  const store = await Store.open({ database, api, pauseMs: 20 });
  tabs.push(store);
  return store;
}

const line = (store: Store) => store.get("beat", BEAT)?.data.line;
const studioLine = () => (studio.entities.get(BEAT)?.data as DataOf<"beat">).line;
const rev = (id: string) => studio.entities.get(id)?.rev ?? 0;
const crewWrites = (text: string) => studio.write({ label: "Punch up", ops: [{ op: "patch", id: BEAT, baseRev: rev(BEAT), patch: { line: text } }] });
const deletedElsewhere = (ids: readonly string[]) => studio.write({ label: "Cut", ops: ids.map((id) => ({ op: "delete" as const, id, baseRev: rev(id) })) });
const upgraded = (store: Store) => vi.waitFor(() => expect(store.copy).toBe(1));
const leave = async (store: Store) => {
  await store.saved();
  store.close();
};

/** Everything a value was, one after the other, from now on. */
function watch<T>(store: Store, read: () => T): T[] {
  const seen = [read()];
  store.subscribe(() => {
    const now = read();
    if (now !== seen.at(-1)) seen.push(now);
  });
  return seen;
}

/** Takes the mark of the fresh copy away, as on a device that last ran an older ALM. */
async function lastRanAnOlderAlm(): Promise<void> {
  const disk = await openDB(database, 1);
  const meta = await disk.get("meta", "sync");
  delete meta.copy;
  await disk.put("meta", meta, "sync");
  disk.close();
}

/** A device that knows the film. */
async function oldDevice(work: (store: Store) => Promise<void> = async () => undefined): Promise<void> {
  const store = await open();
  store.start();
  await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  await work(store);
  await leave(store);
  await lastRanAnOlderAlm();
  isOffline = false;
}

const writesOffline = async (store: Store) => {
  isOffline = true;
  store.edit("beat", BEAT, "line", "His words");
};
/** The crew changed the line too, and he has not decided yet. */
const hasToDecide = async (store: Store) => {
  await writesOffline(store);
  await crewWrites("The crew's words");
  isOffline = false;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
};
const asked = (store: Store) => store.lostEdits().flatMap(({ words }) => words);

beforeEach(async () => {
  studio = new FakeStudio();
  database = `fresh-${newId()}`;
  isOffline = false;
  localStorage.clear();
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: PROJECT, projectId: null, data: film },
      { op: "create", kind: "scene", id: SCENE, projectId: PROJECT, data: scene },
      { op: "create", kind: "beat", id: BEAT, projectId: PROJECT, data: beat },
    ],
  });
});
afterEach(() => {
  for (const store of tabs.splice(0)) store.close();
});

describe("words he has to decide about", () => {
  for (const [what, ids] of [
    ["nothing", []],
    ["the line", [BEAT]],
    ["the scene and the line", [BEAT, SCENE]],
    ["the whole film", [BEAT, SCENE, PROJECT]],
  ] as const) {
    it(`are still offered when another device deleted ${what}`, async () => {
      await oldDevice(hasToDecide);
      if (ids.length > 0) await deletedElsewhere(ids);
      const store = await open();
      store.start();
      await upgraded(store);
      await wait(150);
      expect(asked(store)).toEqual(["His words"]);
      await leave(store);
      isOffline = true;
      expect(asked(await open())).toEqual(["His words"]);
    });
  }

  it("are asked about against what the line says now", async () => {
    await oldDevice(hasToDecide);
    await crewWrites("The crew's second try");
    const store = await open();
    store.start();
    await upgraded(store);
    store.resolve(store.lostEdits()[0]?.changeId ?? "", "theirs");
    await wait(100);
    expect(line(store)).toBe("The crew's second try");
  });
});

it("offers unsent words in a line that another device deleted meanwhile", async () => {
  await oldDevice(writesOffline);
  await deletedElsewhere([BEAT]);
  const store = await open({ late: 150 });
  store.start();
  await upgraded(store);
  await vi.waitFor(() => expect(asked(store)).toEqual(["His words"]));
});

it("keeps unsent words on screen while they are sent", async () => {
  await oldDevice(writesOffline);
  const store = await open({ late: 150 });
  const seen = watch(store, () => line(store));
  store.start();
  await upgraded(store);
  await wait(150);
  expect(seen).toEqual(["His words"]);
  expect(studioLine()).toBe("His words");
});

describe("what the studio takes while the copy is on its way", () => {
  /** An upgraded device whose snapshot of the film was read already, and is still on its way. */
  async function onItsWay(events: number | "never" = 0): Promise<Store> {
    await oldDevice();
    const store = await open({ late: 200, events });
    store.start();
    await wait(40);
    return store;
  }

  it("words never jump back", async () => {
    const store = await onItsWay();
    store.edit("beat", BEAT, "line", "Hello again", "Hello");
    const seen = watch(store, () => line(store));
    await upgraded(store);
    await wait(150);
    expect(seen).toEqual(["Hello again"]);
  });

  it("he is not asked to choose between his own words", async () => {
    const store = await onItsWay(200);
    store.edit("beat", BEAT, "line", "Hello again", "Hello");
    await upgraded(store);
    store.edit("beat", BEAT, "line", "Hello again Clarence", "Hello again");
    store.endBurst();
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    expect(store.lostEdits()).toEqual([]);
    expect(studioLine()).toBe("Hello again Clarence");
  });

  it("a new film stays", async () => {
    const store = await onItsWay();
    store.change("New", (tx) => tx.create("project", { id: "p2", projectId: null, data: film }));
    const seen = watch(store, () => store.get("project", "p2") !== undefined);
    await upgraded(store);
    await wait(150);
    expect(seen).toEqual([true]);
  });

  it("a line he deletes stays deleted", async () => {
    const store = await onItsWay();
    store.change("Cut", (tx) => tx.delete(BEAT));
    const seen = watch(store, () => store.get("beat", BEAT) !== undefined);
    await upgraded(store);
    await wait(150);
    expect(seen).toEqual([false]);
  });

  it("is on the device when the line drops right after", async () => {
    const store = await onItsWay("never");
    store.edit("beat", BEAT, "line", "Hello again", "Hello");
    await upgraded(store);
    await leave(store);
    isOffline = true;
    expect(line(await open())).toBe("Hello again");
  });
});
