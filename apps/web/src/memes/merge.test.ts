import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataOf } from "../protocol";
import { Api, Store, tieLine } from "../store";
import { mergeMeme } from "../store/merge/meme";
import { FakeStudio } from "../test/studio";
import { canCrop, isStill, LAYOUTS, type Layout, type Meme, nameOf, needsClip, needsPicture, readMeme, relayout, SHAPES, slotsOf, writeMeme } from "./meme";
import { saveMeme } from "./rounds";

const PROJECT = "p1";
const CUT = "01a29d9e-91e0-7001-8001-000000000001";
const CLIP = "clip";
const file: DataOf<"asset"> = { sha256: "a".repeat(64), name: "mugs.mp4", mime: "video/mp4", bytes: 1, media: "video", width: 1280, height: 720, frames: 264, fps: 24, rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} };
const read = (cut: Parameters<typeof readMeme>[0]) => readMeme(cut, (id) => (id === CLIP ? file : undefined));

const start = (layout: Layout = "over"): Meme => {
  const over: Meme = { layout: "over", words: { top: "incident report", bottom: "no incident" }, places: {}, picture: { assetId: CLIP, media: "video", ratio: 1280 / 720, in: 72, frames: 96, focus: { x: 50, y: 50 } }, shape: "original", muted: false };
  return layout === "over" ? over : relayout(over, layout);
};
const say = (words: string) => (meme: Meme): Meme => ({ ...meme, words: { ...meme.words, [slotsOf(meme.layout)[0] ?? ""]: words } });
const trim = (meme: Meme): Meme => (meme.picture && !isStill(meme) ? { ...meme, picture: { ...meme.picture, in: 100, frames: 48 } } : meme);
const asStill = (meme: Meme): Meme => (meme.picture && !needsClip(meme.layout) ? { ...meme, picture: { ...meme.picture, media: "image", in: 0, frames: 0 } } : meme);
const into = (layout: Layout) => (meme: Meme): Meme => relayout(meme, layout);

describe("two people at one meme", () => {
  const merged = (was: Meme, mine: Meme, theirs: Meme) => {
    const cutOf = (meme: Meme) => ({ name: nameOf(meme), ...writeMeme(meme, 24) });
    const { cut, ties } = mergeMeme(cutOf(was), cutOf(mine), cutOf(theirs));
    return { cut, ties, meme: read({ ...cut, sections: [...cut.sections] }) };
  };
  const pairs = LAYOUTS.flatMap((from) => LAYOUTS.filter((to) => to !== from && (needsPicture(from) || !needsPicture(to))).map((to) => [from, to] as const));

  it.each(pairs)("%s, while the other made it %s: his line is on a whole meme", (from, to) => {
    const was = start(from);
    const mine = say("his line")(was);
    const { cut, meme, ties } = merged(was, mine, into(to)(was));
    expect(meme).toEqual(mine);
    expect(cut).toEqual({ name: nameOf(mine), ...writeMeme(mine, 24) });
    // Said once, whether or not there were words under it.
    expect(tieLine(ties)).toContain("Undo brings it back.");
  });

  it.each(pairs)("%s that he made %s, while the other wrote on it: his layout is whole", (from, to) => {
    const was = start(from);
    const mine = into(to)(was);
    const { cut, ties } = merged(was, mine, say("their line")(was));
    expect(cut).toEqual({ name: nameOf(mine), ...writeMeme(mine, 24) });
    expect(tieLine(ties)).toContain("“their line”");
  });

  it("keeps my shape whole when both chose another one, with what they trimmed", () => {
    const was = start("bar");
    const { cut } = merged(was, { ...was, shape: "9:16" }, trim({ ...was, shape: "16:9" }));
    expect(cut).toEqual({ name: nameOf(was), ...writeMeme(trim({ ...was, shape: "9:16" }), 24) });
  });

  const crop = (x: number) => (meme: Meme): Meme => (meme.picture && (canCrop(meme).x || canCrop(meme).y) ? { ...meme, picture: { ...meme.picture, focus: { x, y: 50 } } } : meme);
  const shapes = SHAPES.map((shape) => (meme: Meme): Meme => ({ ...meme, shape }));
  const begins = LAYOUTS.flatMap((from) => shapes.flatMap((shape) => [start(from), asStill(start(from))].map((meme) => crop(30)(shape(meme)))));

  it("never mixes two layouts or two shapes, whatever each of them did", () => {
    const edits = [say("a line"), trim, crop(10), crop(80), (meme: Meme): Meme => ({ ...meme, muted: true }), ...shapes, ...LAYOUTS.map(into)];
    for (const was of begins) {
      for (const [one, other] of edits.flatMap((a) => edits.map((b) => [a, b] as const))) {
        const [mine, theirs] = [one(was), other(was)];
        // Nothing with a picture can come out of one that has none.
        if ([mine, theirs].some((meme) => needsPicture(meme.layout) && !meme.picture)) continue;
        if ([mine, theirs].some((meme) => needsClip(meme.layout) && isStill(meme))) continue;
        const { cut, meme } = merged(was, mine, theirs);
        expect(meme, JSON.stringify([was, mine, theirs])).toBeDefined();
        // What is there is exactly what this app would have written.
        if (meme) expect(cut, JSON.stringify([was, mine, theirs])).toEqual({ name: nameOf(meme), ...writeMeme(meme, 24) });
      }
    }
  });
});

/** One studio, and two devices that each keep their own copy. */
describe("two devices", () => {
  let studio: FakeStudio;
  let devices: { store: Store; setOnline: (on: boolean) => void }[] = [];

  async function device() {
    let isDown = false;
    const down = new Set<AbortController>();
    const fetch: typeof studio.fetch = async (path, init) => {
      if (isDown) throw new TypeError("offline");
      const line = new AbortController();
      down.add(line);
      return studio.fetch(path, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, line.signal]) : line.signal });
    };
    const store = await Store.open({ database: `device-${crypto.randomUUID()}`, api: new Api(fetch), pauseMs: 1 });
    store.start();
    await vi.waitFor(() => expect(store.get("cut", CUT)).toBeDefined());
    const setOnline = (on: boolean) => {
      isDown = !on;
      if (on) window.dispatchEvent(new Event("online"));
      else for (const line of down) line.abort();
    };
    const made = { store, setOnline };
    devices.push(made);
    return made;
  }
  const seen = (store: Store) => {
    const cut = store.get("cut", CUT);
    return cut && read(cut.data);
  };
  const nameAt = (store: Store) => store.get("cut", CUT)?.data.name;

  beforeEach(async () => {
    localStorage.clear();
    devices = [];
    studio = new FakeStudio();
    const meme = start();
    await studio.write({
      label: "Seed",
      ops: [
        { op: "create", kind: "project", id: PROJECT, projectId: null, data: { type: "meme", title: "Mugs", stage: "idea", workspace: "studio", fps: 24, aspect: "1:1", archived: false } },
        { op: "create", kind: "asset", id: CLIP, projectId: null, data: file },
        { op: "create", kind: "cut", id: CUT, projectId: PROJECT, data: { name: nameOf(meme), number: 1, status: "draft", basis: {}, ...writeMeme(meme, 24) } },
      ],
    });
  });
  afterEach(() => devices.forEach(({ store }) => store.close()));

  /** He works offline, the other device doesn't, and then he is back. */
  async function meet(his: (store: Store) => void, other: (store: Store) => void) {
    const [mine, theirs] = [await device(), await device()];
    mine.setOnline(false);
    his(mine.store);
    other(theirs.store);
    await vi.waitFor(() => expect(theirs.store.waitingCount).toBe(0));
    mine.setOnline(true);
    await vi.waitFor(() => expect(mine.store.waitingCount).toBe(0));
    await vi.waitFor(() => expect(theirs.store.get("cut", CUT)?.rev).toBe(mine.store.get("cut", CUT)?.rev));
    expect(theirs.store.get("cut", CUT)?.data).toEqual(mine.store.get("cut", CUT)?.data);
    return { mine: mine.store, theirs: theirs.store };
  }
  const write = (label: string, make: (meme: Meme) => Meme) => (store: Store) => void saveMeme(store, CUT, label, make);

  it("writing different lines ends with both on the picture, on both, and nobody is asked", async () => {
    const { mine, theirs } = await meet(write("Change the words", (meme) => ({ ...meme, words: { ...meme.words, top: "his top" } })), write("Change the words", (meme) => ({ ...meme, words: { ...meme.words, bottom: "their bottom" } })));
    for (const store of [mine, theirs]) {
      expect(seen(store)?.words).toEqual({ top: "his top", bottom: "their bottom" });
      expect(nameAt(store)).toBe("his top / their bottom");
      expect(store.lostEdits()).toEqual([]);
    }
    expect(mine.notice).toBeNull();
  });

  it("keeps his words on the picture when the other changed the layout, and undo gives the layout back", async () => {
    const { mine, theirs } = await meet(write("Change the words", (meme) => ({ ...meme, words: { ...meme.words, top: "his top" } })), write("Another layout", (meme) => relayout(meme, "bar")));
    for (const store of [mine, theirs]) {
      expect(seen(store)).toEqual({ ...start(), words: { top: "his top", bottom: "no incident" } });
      expect(store.lostEdits()).toEqual([]);
    }
    expect(mine.notice?.text).toContain("Undo brings it back.");
    mine.undo();
    await vi.waitFor(() => expect(seen(theirs)).toEqual(relayout(start(), "bar")));
    expect(seen(mine)).toEqual(relayout(start(), "bar"));
    expect(nameAt(theirs)).toBe("incident report no incident");
  });

  it("shows him his words and nothing else when the studio could not take them, on a still picture too", async () => {
    await studio.write({ label: "Use a still", ops: [{ op: "patch", id: CUT, baseRev: 1, patch: writeMeme(asStill(start()), 24) }] });
    const [mine, theirs] = [await device(), await device()];
    mine.setOnline(false);
    write("Change the words", (meme) => ({ ...meme, words: { ...meme.words, top: "his top" } }))(mine.store);
    theirs.store.change("Approve", (tx) => tx.patch("cut", CUT, { status: "approved" }));
    await vi.waitFor(() => expect(theirs.store.waitingCount).toBe(0));
    mine.setOnline(true);
    await vi.waitFor(() => expect(mine.store.lostEdits().map(({ words }) => words)).toEqual([["his top", "no incident", "his top / no incident"]]));
  });

  it("never asks about the name of a cut. The last one to send it wins", async () => {
    const title = { name: "First cut", sections: [{ id: "a", type: "card" as const, frames: 24, template: "title", text: { title: "Hi" } }], signs: [] };
    await studio.write({ label: "Make it a film", ops: [{ op: "patch", id: CUT, baseRev: 1, patch: title }] });
    const rename = (name: string) => (store: Store) => void store.change("Rename", (tx) => tx.patch("cut", CUT, { name }));
    const { mine, theirs } = await meet(rename("Nonna’s cut"), rename("Al Dente"));
    expect([nameAt(mine), nameAt(theirs)]).toEqual(["Nonna’s cut", "Nonna’s cut"]);
    expect(mine.lostEdits()).toEqual([]);
  });
});
