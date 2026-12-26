// @vitest-environment node
import { describe, expect, it } from "vitest";
import { canCrop, isStill, LAYOUTS, type Meme, nameOf, readMeme, relayout, slotsOf, typeInto, windowOf, withLines, writeMeme } from "./meme";
import type { Film } from "../film";
import { repeated } from "./repeat";
import { findMoments, movementIn, TILE } from "./moments";

const wide = { width: 1280, height: 720 };
const clip = { assetId: "clip", media: "video" as const, ratio: 16 / 9, in: 40, frames: 96, focus: { x: 50, y: 50 } };
const meme = (change: Partial<Meme> = {}): Meme => ({ layout: "over", words: { top: "nobody asked", bottom: "and yet" }, places: {}, picture: clip, shape: "original", muted: false, ...change });
const again = (one: Meme) => readMeme(writeMeme(one, 24), () => wide);

describe("a meme in a cut", () => {
  it("comes back as it was, words, places, crop and all", () => {
    const moved = meme({ shape: "1:1", places: { top: { x: 20, y: 35 } }, muted: true, picture: { ...clip, focus: { x: 80, y: 50 } } });
    expect(again(moved)).toEqual(moved);
    const image = { ...clip, media: "image" as const, in: 0, frames: 0, focus: { x: 50, y: 10 } };
    expect(again(meme({ layout: "line", words: { words: "hm" }, picture: image, shape: "16:9" }))).toMatchObject({ layout: "line", words: { words: "hm" }, picture: image });
  });

  it("isn't read from a cut that is something else", () => {
    expect(readMeme({ sections: [{ id: "a", type: "card", frames: 24, template: "title", text: {} }] }, () => wide)).toBeUndefined();
    expect(readMeme(writeMeme(meme(), 24), () => undefined)).toBeUndefined();
  });

  it("keeps its signs inside the film, and opens with the words alone when asked", () => {
    const { sections, signs } = writeMeme(meme({ layout: "open", words: { words: "my first day" } }), 24);
    expect(sections.map(({ type }) => type)).toEqual(["card", "clip"]);
    expect(signs[0]?.frames).toBe(sections[0]?.frames);
  });

  it("puts white above a picture and never over it, at the picture's own shape", () => {
    for (const ratio of [16 / 9, 1, 9 / 16]) {
      const { fit, from, to } = windowOf(meme({ layout: "bar", picture: { ...clip, ratio } }));
      expect([fit, Number(to.toFixed(3))]).toEqual(["contain", 1]);
      expect(from).toBeCloseTo(0.24);
    }
    const square = windowOf(meme({ layout: "bar", shape: "9:16" }));
    expect(square.to - square.from).toBeCloseTo(0.316, 2);
    expect(square.at.y).toBeGreaterThanOrEqual(0);
    expect(square.at.y).toBeLessThanOrEqual(100);
  });

  it("can be pulled only where there is more picture than frame", () => {
    expect(canCrop(meme())).toEqual({ x: false, y: false });
    expect(canCrop(meme({ shape: "9:16" }))).toEqual({ x: true, y: false });
  });

  it("leaves the clip and its sound behind when the words stand alone", () => {
    const poster = relayout(meme(), "poster");
    expect(isStill(poster)).toBe(true);
    expect(writeMeme(poster, 24).sections.map(({ type }) => type)).toEqual(["card"]);
  });

  it("never cuts its name through an emoji", () => {
    const name = nameOf(meme({ layout: "poster", words: { words: `${"a".repeat(59)}😀 and more` } }));
    expect(name).toBe(`${"a".repeat(59)}😀`);
  });

  it("loses no words on the way to another layout", () => {
    expect(relayout(meme(), "bar").words).toEqual({ words: "nobody asked\nand yet" });
    expect(relayout(meme({ layout: "poster", words: { words: "no lifeguard" } }), "sign").words).toEqual({ head: "Notice", words: "no lifeguard" });
  });
});

describe("moments", () => {
  const quiet = Array.from({ length: 1200 }, () => 6);
  it("finds a bang, and starts before it", () => {
    const loud = quiet.with(700, 250).with(701, 240);
    const [first] = findMoments({ frames: 288, fps: 24, loud, moving: [] });
    expect(first?.because).toBe("sound");
    expect(first?.peak).toBeCloseTo(168, -1);
    expect(first?.in).toBeLessThan(168 - 24);
    expect((first?.in ?? 0) + (first?.frames ?? 0)).toBeGreaterThan(168 + 24);
  });

  it("finds a jump in a silent clip, and stays inside it", () => {
    const moving = Array.from({ length: 40 }, (_, index) => (index === 38 ? 90 : 2));
    const [first] = findMoments({ frames: 480, fps: 24, loud: [], moving });
    expect(first?.because).toBe("movement");
    expect((first?.in ?? 0) + (first?.frames ?? 0)).toBeLessThanOrEqual(480);
  });

  it("offers something for a clip where nothing happens, and all of a short one", () => {
    expect(findMoments({ frames: 480, fps: 24, loud: [], moving: [] })).toHaveLength(1);
    expect(findMoments({ frames: 60, fps: 24, loud: quiet, moving: [] })).toMatchObject([{ in: 0, frames: 60 }]);
  });

  it("reads movement from a filmstrip, tile by tile", () => {
    const [across, down] = [2 * TILE.width, TILE.height];
    const gray = Uint8Array.from({ length: across * down }, (_, at) => (at % across < TILE.width ? 0 : 200));
    expect(movementIn(gray, 2, 2)).toEqual([0, 200]);
  });
});

describe("words that meet somebody else's", () => {
  const typed = (slot: string, words: string, base: string) => ({ [slot]: { words, base } });

  it("stay, and theirs are offered, when the line itself is gone", () => {
    const now = { ...relayout(meme(), "line"), words: { words: "their own joke" } };
    const { meme: next, theirs } = typeInto(now, typed("top", "his words", "nobody asked"), meme());
    expect(next.words).toEqual({ words: "his words\nand yet" });
    expect(theirs).toEqual({ words: "their own joke" });
  });

  const notice = meme({ layout: "sign", words: { head: "Notice", words: "Notice" } });
  const plain = (words: string) => meme({ layout: "bar", words: { words } });
  it.each<[string, Meme, Meme["layout"], ReturnType<typeof typed>, Record<string, string>]>([
    ["the first of two", meme(), "bar", typed("top", "nobody at all asked", "nobody asked"), { words: "nobody at all asked\nand yet" }],
    ["the second of two", meme(), "bar", typed("bottom", "and yet, a slide deck", "and yet"), { words: "nobody asked\nand yet, a slide deck" }],
    ["one that says the same as the heading", notice, "note", typed("words", "Please leave", "Notice"), { words: "Notice\nPlease leave" }],
    ["one that grows to say what the next one says", meme(), "bar", typed("top", "nobody asked\nand yet", "nobody asked"), { words: "nobody asked\nand yet\nand yet" }],
    ["one he empties", meme(), "bar", typed("top", "", "nobody asked"), { words: "and yet" }],
    ["one he begins", meme({ words: { top: "", bottom: "and yet" } }), "bar", typed("top", "h", ""), { words: "h\nand yet" }],
    ["an only line", plain("one"), "over", typed("words", "one more", "one"), { top: "one more", bottom: "" }],
    ["one with empty rows around it", plain("\none "), "line", typed("words", "\none\n", "\none "), { words: "\none\n" }],
  ])("go where the new layout has their line: %s", (_, start, to, lines, words) => {
    const now = relayout(start, to);
    expect(typeInto(now, lines, start)).toEqual({ meme: { ...now, words }, theirs: {} });
  });

  it("are asked about when somebody changed only the space around the line", () => {
    expect(typeInto(plain("\nhello"), typed("words", "goodbye", "hello"), plain("hello"))).toEqual({ meme: plain("goodbye"), theirs: { words: "\nhello" } });
  });

  it("leave what somebody wrote on another line of the new layout", () => {
    const now = meme({ words: { top: "one", bottom: "their own" } });
    expect(typeInto(now, typed("words", "one more", "one"), plain("one"))).toEqual({ meme: { ...now, words: { top: "one more", bottom: "their own" } }, theirs: {} });
  });

  it.each(LAYOUTS.flatMap((from) => LAYOUTS.filter((to) => to !== from).map((to) => [from, to] as const)))("stay one line when %s becomes %s under it, pause after pause", (from, to) => {
    const said: Record<string, string> = { top: "one", bottom: "two", head: "Notice", words: "one" };
    for (const slot of slotsOf(from)) {
      for (const base of [said[slot] ?? "", `${said[slot]} `, `${said[slot]}\nand more`]) {
        let began = meme({ layout: from, words: { ...Object.fromEntries(slotsOf(from).map((each) => [each, said[each] ?? ""])), [slot]: base } });
        let now = relayout(began, to);
        for (const [before, words] of [[base, `${base} h`], [`${base} h`, `${base} hold on`]] as const) {
          const lines = typed(slot, words, before);
          const { meme: next, theirs } = typeInto(now, lines, began);
          expect(theirs, `${slot}: ${base}`).toEqual({});
          began = withLines(began, lines);
          now = next;
          expect(now).toEqual(relayout(began, to));
        }
      }
    }
  });

  it.each(["bar", "line"] as const)("are the ones on the picture, and he is asked, when both added a row and the layout went from bar to %s", (layout) => {
    const now = meme({ layout, words: { words: "hello\nworld!" } });
    expect(typeInto(now, typed("words", "hello\nworld?", "hello"), plain("hello"))).toEqual({ meme: { ...now, words: { words: "hello\nworld?" } }, theirs: { words: "hello\nworld!" } });
  });

  it("are there once when both wrote the same", () => {
    const now = meme({ layout: "bar", words: { words: "hello\nworld" } });
    expect(typeInto(now, typed("words", "hello\nworld", "hello"))).toEqual({ meme: now, theirs: {} });
  });

  it("find a place in every layout there is", () => {
    for (const layout of LAYOUTS) {
      for (const slot of ["top", "bottom", "head", "words"]) {
        const { meme: next } = typeInto({ ...meme({ layout }), words: {} }, typed(slot, "kept", ""));
        expect(JSON.stringify(writeMeme(next, 24).signs), `${slot} in ${layout}`).toContain("kept");
      }
    }
  });
});

describe("a short one beside a long one", () => {
  const film: Film = {
    id: "short", fps: 24, width: 1, height: 1, frames: 40, sounds: [], tracks: [], scores: [], activeScoreId: null, duckDb: 0, ducks: [], captions: [], cues: [], scenes: [], beats: [], shots: [], media: {},
    segments: [{ id: "a", at: 0, frames: 10, picture: { type: "card", template: "ground", text: {} } }, { id: "b", at: 10, frames: 30, picture: { type: "video", assetId: "clip", in: 5, fit: "cover" } }],
    overlays: [{ id: "words", at: 0, frames: 40, template: "meme-over", text: { top: "still here" } }],
  };

  it("starts again until the long one ends, with its words up all the time", () => {
    const long = repeated(film, 100);
    const covered = (parts: readonly { at: number; frames: number }[]) => Array.from({ length: 100 }, (_, frame) => parts.filter(({ at, frames }) => frame >= at && frame < at + frames).length);
    expect(long.frames).toBe(100);
    expect(covered(long.segments).every((count) => count === 1)).toBe(true);
    expect(covered(long.overlays).every((count) => count === 1)).toBe(true);
    expect(new Set(long.segments.map(({ id }) => id)).size).toBe(long.segments.length);
    expect(repeated(film, 40)).toBe(film);
  });
});
