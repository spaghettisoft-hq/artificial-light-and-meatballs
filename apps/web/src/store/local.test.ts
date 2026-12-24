import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import { keepLocal, localSaved, readLocal, restoreLocal } from "./local";

let database = "";
beforeEach(async () => {
  localStorage.clear();
  database = newId();
  await restoreLocal(database);
});
afterEach(() => vi.restoreAllMocks());

/** The browser was killed, and localStorage is what it was then. */
function forgetTo(then: Record<string, string>): void {
  localStorage.clear();
  for (const [key, text] of Object.entries(then)) localStorage.setItem(key, text);
}
const now = () => Object.fromEntries(Object.entries(localStorage).map(([key, text]) => [key, String(text)]));

it("puts back what localStorage forgot, and what was forgotten on purpose stays so", async () => {
  keepLocal("idea", "A dog");
  keepLocal("note", "More rain");
  const before = now();
  keepLocal("idea", "A dog sells hats");
  keepLocal("heard", "1");
  keepLocal("note", null);
  await localSaved();
  forgetTo(before);
  await restoreLocal(database);
  expect(localStorage.getItem("idea")).toBe("A dog sells hats");
  expect(localStorage.getItem("heard")).toBe("1");
  expect(localStorage.getItem("note")).toBeNull();
  // And it goes on from there.
  keepLocal("idea", "A cat");
  await localSaved();
  forgetTo(before);
  await restoreLocal(database);
  expect(localStorage.getItem("idea")).toBe("A cat");
});

it("leaves alone what is newer than its copy", async () => {
  keepLocal("idea", "A dog");
  await localSaved();
  const older = now();
  // The tab was gone before the copy was made.
  forgetTo({ ...older, idea: "A dog sells hats", "alm.kept": String(Number(older["alm.kept"]) + 1) });
  await restoreLocal(database);
  expect(localStorage.getItem("idea")).toBe("A dog sells hats");
});

it("keeps words and the note about them together when localStorage has room for only one", async () => {
  keepLocal("idea", "A dog");
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string) {
    if (key === "idea") throw new DOMException("Full.", "QuotaExceededError");
  });
  expect(keepLocal("idea", "A dog sells hats")).toBe(true);
  expect(keepLocal("heard", "1")).toBe(true);
  expect(readLocal("idea")).toBe("A dog sells hats");
  set.mockRestore();
  keepLocal("heard", "1");
  await localSaved();
  // The next start, with room again.
  await restoreLocal(database);
  expect(readLocal("idea")).toBe("A dog sells hats");
  expect(readLocal("heard")).toBe("1");
});

it("never puts an old text over one he wrote while a slow disk was opening", async () => {
  keepLocal("idea", "A dog");
  keepLocal("note", "More rain");
  await localSaved();
  forgetTo({});
  const opening = restoreLocal(database);
  keepLocal("idea", "A cat");
  await opening;
  expect(readLocal("idea")).toBe("A cat");
  expect(readLocal("note")).toBe("More rain");
  await localSaved();
  // What he wrote is the newest from then on.
  forgetTo({});
  await restoreLocal(database);
  expect(readLocal("idea")).toBe("A cat");
});

it("doesn't bring back what he took away right before the browser was gone", async () => {
  keepLocal("note", "More rain");
  await localSaved();
  keepLocal("note", null);
  // The copy of that was never made.
  const now = Object.fromEntries(Object.entries(localStorage));
  await localSaved();
  await putCopy({ key: "note", text: "More rain", at: Number(now["alm.kept"]) - 1 });
  await restoreLocal(database);
  expect(readLocal("note")).toBeNull();
});

it("writes the copy again when a disk refused it once", async () => {
  const refuse = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
    throw new DOMException("Not now.", "UnknownError");
  });
  const before = Object.fromEntries(Object.entries(localStorage));
  keepLocal("idea", "A dog");
  await localSaved();
  refuse.mockRestore();
  await vi.waitFor(async () => {
    forgetTo(before);
    await restoreLocal(database);
    expect(readLocal("idea")).toBe("A dog");
  });
});

it("doesn't take what a field opened with for something he wrote", async () => {
  keepLocal("idea", "A dog");
  const before = Object.fromEntries(Object.entries(localStorage));
  keepLocal("idea", "A dog sells hats");
  await localSaved();
  forgetTo(before);
  const opening = restoreLocal(database);
  // The box saves what it found.
  keepLocal("idea", "A dog");
  await opening;
  expect(readLocal("idea")).toBe("A dog sells hats");
});

it("never lets an older text land last", async () => {
  const before = Object.fromEntries(Object.entries(localStorage));
  for (const text of ["A", "A dog", "A dog sells", "A dog sells hats"]) {
    keepLocal("idea", text);
    await Promise.resolve();
  }
  await localSaved();
  forgetTo(before);
  await restoreLocal(database);
  expect(readLocal("idea")).toBe("A dog sells hats");
});

it("finds a text that the first version had no room for", async () => {
  await putCopy({ key: "idea", text: "A dog", at: 1 });
  forgetTo({ idea: "\u0000", "alm.kept": "5" });
  await restoreLocal(database);
  expect(readLocal("idea")).toBe("A dog");
});

it("doesn't bring back one that never had room here and that he took away", async () => {
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, text: string) {
    if (text.length > 5) throw new DOMException("Full.", "QuotaExceededError");
    this[key] = text;
  });
  keepLocal("note", "More rain");
  await localSaved();
  keepLocal("note", null);
  expect(readLocal("note")).toBeNull();
  // Killed before IndexedDB has heard of it.
  const then = now();
  await localSaved();
  expect(localStorage.getItem("note")).toBeNull();
  set.mockRestore();
  await putCopy({ key: "note", text: "More rain", at: Number(then["alm.kept"]) - 1, isOnlyHere: true });
  forgetTo(then);
  await restoreLocal(database);
  expect(readLocal("note")).toBeNull();
  await localSaved();
  await restoreLocal(database);
  expect(readLocal("note")).toBeNull();
});

/** What IndexedDB says about one text. */
async function putCopy(copy: { key: string; text: string | null; at: number; isOnlyHere?: boolean }): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const asked = indexedDB.open(`texts:${database}`);
    asked.onsuccess = () => resolve(asked.result);
  });
  const tx = db.transaction("texts", "readwrite");
  tx.objectStore("texts").put(copy);
  await new Promise((done) => (tx.oncomplete = done));
  db.close();
}
