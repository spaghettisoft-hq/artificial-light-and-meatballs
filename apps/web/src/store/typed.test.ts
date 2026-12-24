import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId, type Section } from "../protocol";
import { olderThanNow } from "./older-lines";
import { type KeptLine, LineDisk, type TypedLine, TypedLines } from "./typed";

const card = (title: string): Section => ({ id: "end", type: "card", frames: 24, template: "title", text: { title } });
const line = (words: string, more: Partial<TypedLine> = {}): TypedLine => ({ cutId: "c1", seen: card("Al Dente"), slot: "title", words, before: "Al Dente", says: "Al Dente", ...more });
const onC1 = ({ cutId }: TypedLine) => cutId === "c1";
const wordsOf = (lines: readonly KeptLine[]) => lines.map(({ words, before }) => [words, before]);

let database: string;
let alive: Set<string>;
const tabs: TypedLines[] = [];

/** `whenSaved` runs at once unless a test holds it back. */
async function tab(name: string, whenSaved = (work: () => void) => work()): Promise<TypedLines> {
  alive.add(name);
  const typed = new TypedLines({ database, disk: await LineDisk.open(database), owner: name, whenSaved });
  tabs.push(typed);
  return typed;
}
const disk = async () => {
  const lines = await LineDisk.open(database);
  const all = await lines.all();
  lines.close();
  return all;
};
/** The browser is gone, and what it hadn't written of localStorage with it. */
async function kill(name: string): Promise<void> {
  await vi.waitFor(() => expect(Object.keys(localStorage)).toEqual([]));
  alive.delete(name);
}

beforeEach(() => {
  database = `typed-${newId()}`;
  alive = new Set();
  localStorage.clear();
  const locks = {
    query: async () => ({ held: [...alive].map((name) => ({ name: `alm:${name}` })) }),
    request: async (_: string, __: unknown, work: () => Promise<void>) => work(),
  };
  vi.stubGlobal("navigator", Object.create(navigator, { locks: { value: locks } }));
});
afterEach(() => {
  for (const each of tabs.splice(0)) each.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("words he types on a picture", () => {
  it("are on disk at every letter, with what the line said before the first", async () => {
    const one = await tab("one");
    one.keep(line("H"));
    // The page can be gone before IndexedDB answers.
    expect(Object.values(localStorage).join()).toContain('"words":"H"');
    one.keep(line("Ha", { before: "H", seen: card("H") }));
    one.keep(line("then eat", { slot: "subtitle", before: "" }));
    await kill("one");
    const two = await tab("two");
    const left = await two.take(onC1);
    expect(wordsOf(left)).toEqual([["Ha", "Al Dente"], ["then eat", ""]]);
    expect(left[0]?.seen).toEqual(card("Al Dente"));
  });

  it("know what was saved there at the last letter, and not only at the first", async () => {
    const one = await tab("one");
    one.keep(line("H"));
    one.keep(line("Ha", { before: "H", says: "Theirs" }));
    await kill("one");
    expect(await disk()).toMatchObject([{ words: "Ha", before: "Al Dente", says: "Theirs" }]);
  });

  it("come back from the journal when IndexedDB had no time", async () => {
    const one = await tab("one");
    one.keep(line("Half"));
    alive.delete("one");
    const two = await tab("two");
    expect(wordsOf(await two.take(onC1))).toEqual([["Half", "Al Dente"]]);
    await vi.waitFor(() => expect(Object.keys(localStorage)).toEqual([]));
  });

  it("stay until the change with them is on disk", async () => {
    let landed: () => void = () => undefined;
    const one = await tab("one", (work) => (landed = work));
    one.keep(line("Half"));
    one.letGo(one.on("c1"));
    expect(one.on("c1")).toEqual([]);
    await vi.waitFor(async () => expect(wordsOf(await disk())).toEqual([["Half", "Al Dente"]]));
    landed();
    await vi.waitFor(async () => expect(await disk()).toEqual([]));
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it("don't come back over newer ones when the page closed right after they were saved", async () => {
    const one = await tab("one", () => undefined);
    one.keep(line("Half"));
    one.letGo(one.on("c1"));
    await vi.waitFor(async () => expect(await disk()).toHaveLength(1));
    alive.delete("one");
    const two = await tab("two");
    expect(await two.take(onC1)).toEqual([]);
    expect(await disk()).toEqual([]);
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it("start again from what is saved when he goes on, and stay when the older ones leave", async () => {
    let landed: () => void = () => undefined;
    const one = await tab("one", (work) => (landed = work));
    one.keep(line("Half"));
    one.letGo(one.on("c1"));
    one.keep(line("Half a", { before: "Half" }));
    landed();
    await kill("one");
    expect(wordsOf(await disk())).toEqual([["Half a", "Half"]]);
  });

  it("belong to the tab he types in, for as long as it is open", async () => {
    const one = await tab("one");
    one.keep(line("Half"));
    const two = await tab("two");
    expect(await two.take(onC1)).toEqual([]);
    await kill("one");
    expect(await two.take(onC1)).toHaveLength(1);
    const three = await tab("three");
    expect(await three.take(onC1)).toEqual([]);
  });

  it("come back whatever the clock did since, down to the last letter", async () => {
    const one = await tab("one");
    one.keep(line("H"));
    one.keep(line("Half"));
    await kill("one");
    // The device was ahead, and has been put right while the app was closed.
    vi.setSystemTime(Date.now() - 3_600_000);
    const two = await tab("two");
    expect(wordsOf(await two.take(onC1))).toEqual([["Half", "Al Dente"]]);
  });

  it("wait for the tab that opens their cut", async () => {
    const one = await tab("one");
    one.keep(line("Elsewhere", { cutId: "c2" }));
    alive.delete("one");
    const two = await tab("two");
    expect(await two.take(onC1)).toEqual([]);
    const three = await tab("three");
    expect(wordsOf(await three.take(({ cutId }) => cutId === "c2"))).toEqual([["Elsewhere", "Al Dente"]]);
  });

  it("are offered again for as long as they couldn't be saved, but not while he types them", async () => {
    const one = await tab("one");
    one.keep(line("Half"));
    expect(await one.take(onC1)).toHaveLength(1);
    const asked = one.take(onC1);
    one.keep(line("Half a"));
    expect(wordsOf(await asked)).toEqual([]);
  });

  it("come over from where an earlier release kept them", async () => {
    localStorage.setItem("alm.draft.cards", JSON.stringify([{ cutId: "c1", slot: "title", words: "Half", seen: card("Al Dente") }]));
    localStorage.setItem("alm.draft.words.c1.an-old-tab", JSON.stringify({ words: { words: "no lawyer", base: "the grass" } }));
    const one = await tab("one");
    await vi.waitFor(() => expect(Object.keys(localStorage)).toEqual([]));
    expect((await one.take(onC1)).map(({ seen, slot, words, before }) => [seen, slot, words, before])).toEqual([
      [card("Al Dente"), "title", "Half", "Al Dente"],
      [undefined, "words", "no lawyer", "the grass"],
    ]);
  });
});

describe("words from before a crash", () => {
  const isOlder = (says: string | undefined, now: string | undefined) => {
    const kept: KeptLine = { ...line("Half", { says }), id: "one", owner: "one", holder: "one", at: 1 };
    return olderThanNow([kept], () => now)(kept, now);
  };

  it("are older only when the line was written again after the last letter", () => {
    expect(isOlder("Theirs", "Theirs")).toBe(false);
    expect(isOlder("Theirs", "The whole thought")).toBe(true);
    // It was blank at his last letter, and somebody filled it in since.
    expect(isOlder("", "The whole thought")).toBe(true);
    expect(isOlder("Al Dente", "Half")).toBe(false);
  });

  it("are never beaten by an empty line, or by one that is gone", () => {
    for (const now of ["", "  ", undefined]) expect(isOlder("Theirs", now)).toBe(false);
  });

  it("go by what the line said before he began when an earlier release left them", () => {
    expect(isOlder(undefined, "Al Dente")).toBe(false);
    expect(isOlder(undefined, "The whole thought")).toBe(true);
  });
});
