import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DataOf, newId } from "../protocol";
import { Api, Store } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { leaveNote, reopenNote, sendNotes } from "./actions";
import { crewOf, type Note, stageOf } from "./note-stage";
import { currentOrders, runOrders } from "./orders";

let store: Store;
let studio: FakeStudio;
let stop: () => void;

const noteAt = (id: string): Note => {
  const note = store.get("note", id);
  if (!note) throw new Error("No such note.");
  return note;
};
const write = (body: string, sceneId = "s1") => leaveNote(store, PROJECT, { body, target: { sceneId, start: 0 }, source: "owner" });
const jobs = () => [...studio.entities.values()].filter((entity) => entity.kind === "job");
const stage = (id: string) => stageOf(noteAt(id), crewOf(store.list("job", PROJECT), currentOrders()));

beforeEach(async () => {
  localStorage.clear();
  ({ store, studio } = await openFilm([{ id: "s1", status: "approved", title: "The tree" }, { id: "s2" }]));
  stop = runOrders(store);
});
afterEach(() => {
  stop();
  store.close();
});

describe("sending notes", () => {
  it("is one job for the whole batch, and opens an approved scene in the same change", async () => {
    const ids = [write("One"), write("Two", "s2")];
    sendNotes(store, PROJECT, ids.map(noteAt));
    expect(store.get("scene", "s1")?.data.status).toBe("revise");
    expect(store.notice?.text).toBe("“The tree” is back to Revise, so the crew can work on it.");
    await vi.waitFor(() => expect(jobs()).toHaveLength(1));
    expect(jobs()[0]?.data).toMatchObject({ type: "notes", input: { noteIds: ids } });
    expect(ids.map(stage)).toEqual(["waiting", "waiting"]);
    store.undo();
    expect(store.get("scene", "s1")?.data.status).toBe("approved");
    expect(ids.map(stage)).toEqual(["draft", "draft"]);
  });

  it("asks for nothing when he takes it back before the studio answered", async () => {
    const id = write("Never mind");
    await settled(store);
    const online = studio.fetch;
    store.close();
    // The connection drops, he sends, and he changes his mind.
    store = await Store.open({ database: `orders-${newId()}`, api: new Api((path, init) => (init?.method === "POST" ? Promise.reject(new Error("offline")) : online(path, init))) });
    store.start();
    await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
    stop();
    stop = runOrders(store);
    sendNotes(store, PROJECT, [noteAt(id)]);
    expect(currentOrders()).toHaveLength(1);
    store.undo();
    await vi.waitFor(() => expect(currentOrders()).toHaveLength(0));
    expect(jobs()).toHaveLength(0);
  });

  it("goes out later when the studio was away, even from a new window", async () => {
    const database = `orders-${newId()}`;
    let isAway = true;
    const api = new Api((path, init) => (isAway && init?.method === "POST" ? Promise.reject(new Error("offline")) : studio.fetch(path, init)));
    stop();
    store.close();
    store = await Store.open({ database, api });
    store.start();
    stop = runOrders(store);
    await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
    const id = write("Written on a train");
    sendNotes(store, PROJECT, [noteAt(id)]);
    await store.saved();
    stop();
    store.close();
    expect(jobs()).toHaveLength(0);

    isAway = false;
    store = await Store.open({ database, api });
    expect(noteAt(id).data.body).toBe("Written on a train");
    stop = runOrders(store);
    store.start();
    await vi.waitFor(() => expect(jobs()).toHaveLength(1));
    await vi.waitFor(() => expect(currentOrders()).toHaveLength(0));
    expect(jobs()[0]?.data).toMatchObject({ input: { noteIds: [id] } });
  });

  it("waits between tries when the studio does not answer", async () => {
    const id = write("One", "s2");
    await settled(store);
    let asked = 0;
    store.startJob = () => {
      asked += 1;
      return Promise.reject(new TypeError("offline"));
    };
    sendNotes(store, PROJECT, [noteAt(id)]);
    await vi.waitFor(() => expect(asked).toBe(1));
    await settled(store);
    // Whatever else he does meanwhile is not a reason to ask again.
    write("Two", "s2");
    await settled(store);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toBe(1);
    expect(currentOrders()).toHaveLength(1);
  });

  it("goes back to work with his answer under the note", async () => {
    const id = write("Too fast", "s2");
    sendNotes(store, PROJECT, [noteAt(id)]);
    await settled(store);
    const { rev } = noteAt(id);
    await studio.write({ label: "Done", ops: [{ op: "patch", id, baseRev: rev, patch: { state: "done", reply: "Slower." } }] });
    await vi.waitFor(() => expect(stage(id)).toBe("done"));
    reopenNote(store, noteAt(id), "Still too fast");
    expect(noteAt(id).data).toMatchObject({ body: "Too fast\nStill too fast", state: "sent" });
    expect(noteAt(id).data.reply).toBeUndefined();
    await vi.waitFor(() => expect(jobs()).toHaveLength(2));
  });
});

describe("where a note is", () => {
  const nobody = { busy: new Set<string>(), stopped: new Map<string, string>() };
  const note = (data: Partial<DataOf<"note">>) => ({ id: "n", data: { body: "", target: {}, source: "owner", state: "draft", ...data } }) as const;

  it("tells his own words from a guest's, a finding, and one he took on", () => {
    expect(stageOf(note({}), nobody)).toBe("draft");
    expect(stageOf(note({ source: "guest" }), nobody)).toBe("guest");
    expect(stageOf(note({ source: "panel" }), nobody)).toBe("finding");
    expect(stageOf(note({ source: "panel", state: "queued" }), nobody)).toBe("accepted");
    expect(stageOf(note({ state: "queued" }), { ...nobody, busy: new Set(["n"]) })).toBe("waiting");
  });

  it("does not say somebody is working when their job has stopped", () => {
    const stopped = { ...nobody, stopped: new Map([["n", "Out of breath."]]) };
    expect(stageOf(note({ state: "working" }), nobody)).toBe("working");
    expect(stageOf(note({ state: "working" }), stopped)).toBe("failed");
  });
});
