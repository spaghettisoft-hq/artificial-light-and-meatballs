import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderCard } from "../player/cards/card";
import { contrast, GRID, readTones, type Tone, veilNeeded, writeTones } from "../player/cards/tones";
import { layersFor } from "../player/cards/veil";
import { newId } from "../protocol";
import { Api, Store } from "../store";
import { FakeStudio } from "../test/studio";
import { LARGE_TEXT, paletteOf, readableOn, schemesFrom, SMALL_TEXT } from "./colors";
import { areAlike } from "./grab-frame";
import { cellsOf } from "./look";
import { markFor, optionsFrom } from "./options";
import { apart, carryBox, frameOf, keepIn, resize, snap, toBox, toPlace } from "./places";
import { cropAround, interestOf, middleOf, shapeFor, SIZES } from "./sizes";
import { readVersion, type Version, writeVersion } from "./version";
import { addSizes, addVersion, editVersion, removeVersion, reshape, sizesIn, versionsIn } from "./versions";
import { wordsFrom } from "./words";

const SQUARE = { width: 1080, height: 1080 };
const KIT = ["#7a2217", "#c0422c", "#e0862b", "#f2c14e", "#fbf6ea"];
const cells = (tone: (row: number, column: number) => Tone): Tone[] => Array.from({ length: GRID * GRID }, (_, at) => tone(Math.floor(at / GRID), at % GRID));
const flat = (value: number): Tone => ({ low: value, high: value });

describe("words from an idea", () => {
  it("makes the first sentence the headline and the rest smaller", () => {
    expect(wordsFrom("Movie night on the roof. Friday at eight. Bring a blanket")).toEqual({ title: "Movie night on the roof", line: "Friday at eight", fine: "Bring a blanket" });
    expect(wordsFrom("Movie night?\nFriday")).toMatchObject({ title: "Movie night?", line: "Friday" });
  });
  it("leaves out what he is asking for, and takes quotes as they stand", () => {
    expect(wordsFrom("a poster for the long simmer").title).toBe("The long simmer");
    expect(wordsFrom("I need a social card that says “wait for it.”").title).toBe("wait for it");
    expect(wordsFrom("Poster boy").title).toBe("Poster boy");
  });
  it("hears which shape he means", () => {
    expect(["A poster for Friday", "YouTube thumbnail", "An Instagram story", "Supper"].map(shapeFor)).toEqual(["poster", "wide", "story", "square"]);
  });
});

describe("colors", () => {
  it.each([[KIT], [["#ff0000"]], [[]], [["#777777", "#888888"]], [["#ffffff", "#fefefe", "#00ffcc"]]])("always gives ink that reads, whatever the palette is: %s", (palette) => {
    const schemes = schemesFrom(palette);
    expect(schemes.length).toBeGreaterThanOrEqual(2);
    for (const { ground, ink, accent } of schemes) {
      expect(contrast(ink, ground)).toBeGreaterThanOrEqual(SMALL_TEXT);
      expect(contrast(accent, ground)).toBeGreaterThanOrEqual(LARGE_TEXT);
    }
  });
  it("paints with the kit's own colors where they work", () => {
    expect(schemesFrom(KIT).flatMap(({ ground, ink }) => [ground, ink]).every((hex) => KIT.includes(hex))).toBe(true);
  });
  it("only offers colors that read on a flat ground", () => {
    expect(readableOn("#f2c14e", KIT, SMALL_TEXT)).toEqual(["#7a2217"]);
  });
  it("finds a dark, a light and the loud colors in a picture", () => {
    const pixels = [...Array(60).fill([20, 30, 60, 255]), ...Array(60).fill([240, 230, 210, 255]), ...Array(12).fill([220, 60, 40, 255])].flat();
    const palette = paletteOf(pixels);
    expect(schemesFrom(palette)[0]?.ground).toBe(palette[0]);
    expect(palette).toContain("#dc3c28");
  });
  it("picks the mark that stands out, or none", () => {
    expect(markFor([{ id: "dark", ink: "#222222" }, { id: "light", ink: "#f0f0f0" }], "#101010")?.id).toBe("light");
    expect(markFor([{ id: "dark", ink: "#141414" }], "#101010")).toBeUndefined();
  });
});

describe("words that read on any picture", () => {
  const lying = (range: Tone, y: number, over = {}) => ({ rect: { x: 0.1, y, w: 0.6, h: 0.2 }, range, ink: "#f8f5ee", least: 4.6, isFixed: false, ...over });
  const reads = (ink: string, range: Tone, layer: { veil: string; alpha: number } | undefined) => veilNeeded(ink, layer?.veil ?? "#000000", range, 4.6) <= (layer?.alpha ?? 0) + 1e-9;

  it("adds nothing where nothing is needed", () => {
    expect(layersFor([lying(flat(0.05), 0.7)], "#14161a", "#f8f5ee").layers).toEqual([]);
  });
  it("turns the letters dark on a pale sky instead of darkening the sky", () => {
    expect(layersFor([lying(flat(0.95), 0.1)], "#14161a", "#f8f5ee")).toEqual({ layers: [], inks: ["#14161a"] });
  });
  it.each([0, 0.2, 0.4, 0.5, 0.6, 0.8, 1])("covers a picture this light just enough: %s", (light) => {
    const { layers, inks } = layersFor([lying(flat(light), 0.7), lying({ low: 0, high: 1 }, 0.75)], "#14161a", "#f8f5ee");
    for (const [index, range] of [flat(light), { low: 0, high: 1 }].entries()) expect(reads(inks[index] ?? "", range, layers[0])).toBe(true);
    // One layer. Two that pull different ways would undo each other.
    expect(layers.length).toBe(1);
  });
  it("keeps the color he chose, and finds a layer it reads on", () => {
    const { layers, inks } = layersFor([lying(flat(0.5), 0.7, { ink: "#14161a", isFixed: true })], "#14161a", "#f8f5ee");
    expect(inks).toEqual(["#14161a"]);
    expect(reads("#14161a", flat(0.5), layers[0])).toBe(true);
  });
  it("doesn't trust what shows through a cut-out", () => {
    const [cell] = cellsOf(Array.from({ length: GRID * GRID * 4 * 4 }, (_, at) => (at % 4 === 3 ? 0 : 128)));
    expect(cell).toEqual({ low: 0, high: 1 });
  });
  it("keeps what it measured in the words of the card", () => {
    const tones = { ratio: 1.5, cells: cells((row) => ({ low: row / 15, high: 1 })) };
    expect(readTones(writeTones(tones))).toEqual(tones);
    expect(readTones("nonsense")).toBeUndefined();
  });
});

describe("placing", () => {
  const square = frameOf(SQUARE);
  const tall = frameOf({ width: 1080, height: 1920 });
  it("keeps a corner in its corner in every shape", () => {
    const place = toPlace({ x: 100 - 7 - 30, y: 7, w: 30, h: 10 }, square);
    const box = toBox(place, 10, tall);
    expect([box.x + box.w, box.y]).toEqual([expect.closeTo(93), expect.closeTo(7)]);
  });
  it("never pushes something past the margin off a taller picture", () => {
    const place = toPlace({ x: 20, y: 1, w: 40, h: 20 }, square);
    expect(carryBox(place, { frame: square, h: 20 }, { frame: tall, h: 20 }).y).toBeCloseTo(1);
  });
  it("moves pieces apart that would land on each other", () => {
    const moved = apart(new Map([["title", { x: 7, y: 40, w: 80, h: 30 }], ["line", { x: 7, y: 50, w: 60, h: 10 }], ["logo", { x: 90, y: 50, w: 5, h: 5 }]]), square);
    expect(moved.get("line")?.y).toBeGreaterThanOrEqual(70);
    expect(moved.get("logo")?.y).toBe(50);
  });
  it("snaps to a line within reach and says which", () => {
    const { box, guides } = snap({ x: 29.2, y: 60, w: 40, h: 10 }, { x: [50], y: [7] }, 1);
    expect(box.x).toBeCloseTo(30);
    expect(guides).toEqual([{ axis: "x", at: 50 }]);
    expect(snap({ x: 20, y: 60, w: 40, h: 10 }, { x: [50], y: [7] }, 1).guides).toEqual([]);
  });
  it("resizes from a corner without moving the opposite one", () => {
    const { box, times } = resize({ x: 10, y: 10, w: 40, h: 20 }, "nw", -20, -10, { least: 5, most: 86 });
    expect(times).toBeCloseTo(1.5);
    expect([box.x + box.w, box.y + box.h]).toEqual([expect.closeTo(50), expect.closeTo(30)]);
    expect(resize({ x: 10, y: 10, w: 40, h: 20 }, "se", 900, 900, { least: 5, most: 86 }).box.w).toBe(86);
  });
  it("gives a line that is added after a move a place of its own", () => {
    const text = { design: "full", title: "Supper", line: "Friday" };
    const lineOf = (more: Record<string, string>) => renderCard({ template: "design", text: { ...text, ...more } }).querySelector<HTMLElement>("[data-slot=line]");
    expect(lineOf({})?.dataset.placed).toBeUndefined();
    expect(lineOf({ titleAt: "0 0 50 12" })?.dataset.placed).toBe("");
  });
  it("lets nothing leave the picture", () => {
    expect(keepIn({ x: -20, y: 95, w: 30, h: 10 }, square)).toEqual({ x: 0, y: 90, w: 30, h: 10 });
  });
  it("keeps the same part of a picture in the middle when the shape changes", () => {
    const point = { x: 0.7, y: 0.5 };
    const crop = cropAround(point, 1.5, 1);
    expect(middleOf(crop, 1.5, 1).x).toBeCloseTo(0.6667);
    expect(middleOf(cropAround(point, 1.5, 9 / 16), 1.5, 9 / 16).x).toBeCloseTo(0.7);
  });
  it("finds where the subject is", () => {
    const { x } = interestOf({ ratio: 1, cells: cells((row, column) => flat(column > 10 && row > 5 && row < 11 ? 1 : 0.1)) });
    expect(x).toBeGreaterThan(0.6);
  });
  it("knows a frame from its neighbor", () => {
    const frame = Array.from({ length: 64 }, (_, at) => at * 3);
    expect(areAlike(frame, frame.map((value) => value + 2))).toBe(true);
    expect(areAlike(frame, frame.toReversed())).toBe(false);
  });
});

describe("versions", () => {
  let studio: FakeStudio;
  let store: Store;
  const projectId = newId();
  beforeEach(async () => {
    studio = new FakeStudio();
    store = await Store.open({ database: newId(), api: new Api(studio.fetch), pauseMs: 1 });
    store.change("Begin", (tx) => tx.create("project", { id: projectId, projectId: null, data: { type: "image", title: "Supper", stage: "idea", workspace: "studio", fps: 24, aspect: "1:1", archived: false } }));
  });
  afterEach(() => store.close());

  const options = (picture = false) =>
    optionsFrom({ words: wordsFrom("Supper"), ...(picture && { picture: { id: "p", tones: writeTones({ ratio: 1.5, cells: cells(() => flat(0.5)) }) } }), kit: { colors: KIT, claims: ["Made in one pot"] }, marks: [{ id: "m", ink: "#f0f0f0" }], faces: [{ family: "Bebas Neue" }], size: SQUARE });
  const read = (id: string): Version => {
    const cut = store.get("cut", id);
    const version = cut && readVersion(cut.data);
    if (!version) throw new Error("It is gone.");
    return version;
  };
  const first = (): string => addVersion(store, projectId, options(true)[0] as Version);

  it("offers five different layouts from what he has, and an approved line where he gave none", () => {
    for (const all of [options(), options(true)]) {
      expect(new Set(all.map(({ design }) => design)).size).toBe(5);
      expect(all.every(({ words }) => words.line === "Made in one pot")).toBe(true);
    }
  });
  it("comes back from the studio exactly as it was", () => {
    const version: Version = { ...(options(true)[2] as Version), inks: { title: "#f2c14e" }, places: { title: { x: 10, y: 20.5, w: 40, size: 12 }, logo: { x: 100, y: 0, w: 18 } }, face: { family: "Kit 1", fileId: "f" } };
    expect(readVersion(writeVersion(version))).toEqual(version);
  });
  it("is not confused by a film's cut", () => {
    expect(readVersion({ ...writeVersion(options()[0] as Version), sections: [{ id: "a", type: "card", template: "title", text: { title: "Hi" }, frames: 24 }] })).toBeUndefined();
  });
  it("changes words and colors in every size, and places in one", () => {
    const id = first();
    const [head] = versionsIn(store, projectId);
    if (!head) throw new Error("No version");
    addSizes(store, head, SIZES.slice(1).map((size) => reshape(head.version, size)));
    expect(versionsIn(store, projectId)).toHaveLength(1);
    const sizes = sizesIn(store, head.cut);
    expect(sizes.map(({ version: { width, height } }) => ({ width, height }))).toEqual(SIZES.map(({ width, height }) => ({ width, height })));
    expect(sizes.map(({ cut }) => cut.data.versionOf)).toEqual([undefined, id, id, id, id]);
    expect(sizes.some(({ cut }) => cut.data.parentId)).toBe(false);

    const story = sizes[2]?.cut.id ?? "";
    editVersion(store, story, (now) => ({ ...now, words: { ...now.words, title: "Late supper" }, places: { title: { x: 0, y: 0, w: 50, size: 9 } } }), "Edit");
    expect(sizes.map(({ cut }) => read(cut.id).words.title)).toEqual(Array(5).fill("Late supper"));
    expect(read(id).places).toEqual({});
    // All of it was one step.
    store.undo();
    expect(sizes.map(({ cut }) => read(cut.id).words.title)).toEqual(Array(5).fill("Supper"));
    expect(read(story).places).toEqual({});
  });
  it("leaves every other version alone, and brings a deleted one back with its sizes", () => {
    const one = first();
    const two = first();
    const before = store.get("cut", one)?.data;
    editVersion(store, two, (now) => ({ ...now, design: "duo" }), "Lay it out");
    expect(store.get("cut", one)?.data).toEqual(before);
    const head = versionsIn(store, projectId).find(({ cut }) => cut.id === two);
    if (!head) throw new Error("No version");
    addSizes(store, head, [reshape(head.version, SIZES[2])]);
    removeVersion(store, head.cut);
    expect(versionsIn(store, projectId).map(({ cut }) => cut.id)).toEqual([one]);
    store.undo();
    expect(sizesIn(store, head.cut)).toHaveLength(2);
  });
});
