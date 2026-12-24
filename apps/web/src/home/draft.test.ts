import { beforeEach, expect, it, vi } from "vitest";
import type { SavedDraft } from "./draft";

const SAFETY = { id: "field-safety" } as const;

const held = new Set<string>();
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  held.clear();
  const request = (name: string) => {
    held.add(name);
    return new Promise(() => undefined);
  };
  vi.stubGlobal("navigator", { locks: { request, query: async () => ({ held: [...held].map((name) => ({ name })) }) } });
});

/** Another window of the browser, with its own box. */
async function openWindow() {
  vi.resetModules();
  sessionStorage.clear();
  const before = new Set(held);
  const { openDrafts, savedDraft, keepDraft, lookForMore, addMore } = await import("./draft");
  await openDrafts();
  const locks = [...held].filter((name) => !before.has(name));
  let box: SavedDraft = savedDraft();
  let more: SavedDraft | undefined;
  const write = (next: SavedDraft & { isOpen?: boolean }) => {
    box = next;
    expect(keepDraft(next)).toBe(true);
  };
  return {
    get text() {
      return box.text;
    },
    get goes() {
      return box.goes;
    },
    get more() {
      return more?.text;
    },
    write,
    type: (words: string) => write({ ...box, text: box.text + words }),
    front: async () => {
      const found = await lookForMore(() => (box.text ? "same" : "all"));
      box = found.goesOn ?? box;
      more = found.more;
    },
    add: () => {
      box = addMore(box) ?? box;
    },
    close: () => {
      for (const name of locks) held.delete(name);
    },
  };
}

it("keeps what he wrote in each of two windows, and says in one what the other has", async () => {
  const [one, two] = [await openWindow(), await openWindow()];
  one.type("A man talks to his fridge.");
  two.type("Then it snows.");
  await two.front();
  expect([two.text, two.more]).toEqual(["Then it snows.", "A man talks to his fridge."]);
  two.add();
  expect(two.text).toBe("Then it snows.\nA man talks to his fridge.");
  await two.front();
  expect(two.more).toBeUndefined();
  // Nothing of the first is missing there, so it goes on with that.
  await one.front();
  expect([one.text, one.more]).toEqual([two.text, undefined]);
});

it("goes on in the window he comes to, and a sent idea is gone from all of them", async () => {
  const one = await openWindow();
  one.type("A dog");
  const two = await openWindow();
  expect(two.text).toBe("A dog");
  two.type(" sells hats");
  await one.front();
  expect(one.text).toBe("A dog sells hats");
  one.type(" in the rain");
  await two.front();
  expect(two.text).toBe("A dog sells hats in the rain");
  two.write({ text: "" });
  await one.front();
  expect(one.text).toBe("");
  for (const each of [one, two]) each.close();
  expect((await openWindow()).text).toBe("");
});

it("brings back both after a crash", async () => {
  const [one, two] = [await openWindow(), await openWindow()];
  one.type("A dog");
  two.type("A cat");
  for (const each of [one, two]) each.close();
  const after = await openWindow();
  await after.front();
  expect([after.text, after.more].toSorted()).toEqual(["A cat", "A dog"]);
});

it("gives nothing away while words are still coming, unless that window is gone", async () => {
  const one = await openWindow();
  one.write({ text: "A ladder that is perfect.", isOpen: true });
  const two = await openWindow();
  await two.front();
  expect([two.text, two.more]).toEqual(["", undefined]);
  // They said what it is for.
  one.write({ text: "A ladder that is perfect. It is for Field Safety.", goes: SAFETY });
  await two.front();
  expect([two.text, two.goes]).toEqual(["A ladder that is perfect. It is for Field Safety.", SAFETY]);
  one.write({ text: "A ladder.", isOpen: true });
  one.close();
  expect((await openWindow()).text).toBe("A ladder.");
});

it("takes over the one text there was for all windows", async () => {
  localStorage.setItem("alm.idea", JSON.stringify({ text: "A dog", goes: SAFETY }));
  const one = await openWindow();
  expect([one.text, one.goes]).toEqual(["A dog", SAFETY]);
  expect((await openWindow()).text).toBe("A dog");
  one.write({ text: "" });
  expect((await openWindow()).text).toBe("");
});

it("leaves nothing behind of windows that are gone", async () => {
  for (let time = 0; time < 5; time++) {
    const one = await openWindow();
    one.type(` ${time}`);
    one.close();
  }
  const last = await openWindow();
  expect(last.text).toBe(" 0 1 2 3 4");
  last.write({ text: "" });
  last.close();
  await openWindow();
  expect(Object.keys(localStorage).filter((key) => key.startsWith("alm.ideas."))).toEqual([]);
});

/** The same order each time, so a failure can be looked at. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * sides);
  };
}

it("never loses a word he hasn't sent, whatever he does in which window", async () => {
  for (let seed = 1; seed <= 150; seed++) {
    const roll = dice(seed);
    const unsent = new Set<string>();
    localStorage.clear();
    held.clear();
    const windows = [await openWindow(), await openWindow()];
    for (let step = 0; step < 25; step++) {
      const at = roll(windows.length);
      const one = windows[at] as (typeof windows)[number];
      const what = roll(10);
      if (what < 4) {
        unsent.add(`w${step}.`);
        one.type(` w${step}.`);
      } else if (what < 7) await one.front();
      else if (what === 7) one.add();
      else if (what === 8) {
        for (const word of one.text.split(/\s+/)) unsent.delete(word);
        one.write({ text: "" });
      } else {
        // Closed or killed, and another one opens.
        one.close();
        windows[at] = await openWindow();
      }
    }
    for (const each of windows) each.close();
    const last = await openWindow();
    for (let more = 0; more < 40; more++) last.add();
    expect([...unsent].filter((word) => !last.text.includes(word)), `seed ${seed}`).toEqual([]);
  }
});
