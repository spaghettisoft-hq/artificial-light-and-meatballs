import { describe, expect, it } from "vitest";
import { engineInputs, type FxPin } from "../../protocol";
import { cornersAt, type Draft, draftKey, EFFECTS, type EffectType, firstFor, keepDraft, ORDER, orderOf, readDraft, stackOf, toggled, turned, whyNot, withPin } from "./fix";
import { artName } from "../../../../../engines/postfx/steps.ts";
import { drawPreview, type Picture } from "./one-frame";

const CLIP = "01a29cb8-190a-7405-b935-652e28049bbf";
const OTHER = "01a29cb8-190a-7405-b935-652e28049bc0";
const NOTHING: Draft = { settings: [], range: undefined };
const pin = (frame: number, by = 0): FxPin => ({ frame, corners: [[0.2 + by, 0.2], [0.6 + by, 0.2], [0.6 + by, 0.6], [0.2 + by, 0.6]] });
const withAll = (types: readonly EffectType[]): Draft => {
  const all = types.reduce(toggled, NOTHING);
  return turned(turned(all, "blend", { over: OTHER }), "logoRepair", { assetId: OTHER, pins: [pin(4)] });
};

describe("the effects he turns on", () => {
  it("go over the clip in one order, whichever came first, and the worker takes every one", () => {
    const draft = withAll([...ORDER].reverse());
    expect(draft.settings.map(({ type }) => type)).toEqual(ORDER);
    const order = orderOf({ ...draft, range: [2, 20] }, { assetId: CLIP, takeId: OTHER }, undefined);
    expect(engineInputs.postfx.parse(order)).toEqual(order);
    expect(order.stack.nodes.map(({ id }) => id)).toEqual(["clip", "other", ...ORDER]);
    expect(order.stack.output).toBe("grain");
    // A stack that was used is never changed. The next one says which it was made from.
    expect(orderOf(draft, { assetId: CLIP }, order.stack.ref, "slowMo")).toMatchObject({ preview: "slowMo", stack: { ref: { number: 2, previousId: order.stack.ref.id } } });
    expect(ORDER.reduce(toggled, draft).settings).toEqual([]);
  });

  it("say what is still missing, and nothing once it can be done", () => {
    expect(whyNot(NOTHING, 48)).toMatch(/Turn on an effect/);
    expect(whyNot(toggled(NOTHING, "grade"), 48)).toBeUndefined();
    expect(whyNot(toggled(NOTHING, "blend"), 48)).toMatch(/Choose the take/);
    const logo = toggled(NOTHING, "logoRepair");
    expect(whyNot(logo, 48)).toMatch(/Choose the picture/);
    expect(whyNot(turned(logo, "logoRepair", { assetId: OTHER }), 48)).toMatch(/four corners/);
    const pinned = turned(logo, "logoRepair", { assetId: OTHER, pins: [pin(4)] });
    expect(whyNot(pinned, 48)).toBeUndefined();
    expect(whyNot({ ...pinned, range: [10, 20] }, 48)).toMatch(/A pin is on a frame without effects/);
    expect(whyNot(toggled(NOTHING, "wgsl"), 48)).toBeUndefined();
    expect(whyNot(turned(toggled(NOTHING, "wgsl"), "wgsl", { source: "loop {}" }), 48)).toMatch(/shader isn’t right/);
  });

  it("are never asked for when the server or the worker would only refuse them", () => {
    const logo = (corners: FxPin["corners"]) => turned(toggled(NOTHING, "logoRepair"), "logoRepair", { assetId: OTHER, pins: [{ frame: 4, corners }] });
    expect(whyNot(logo([[0.2, 0.2], [0.6, 0.6], [0.6, 0.2], [0.2, 0.6]]), 48)).toMatch(/corners in frame 5 cross/);
    expect(whyNot(turned(toggled(NOTHING, "logoRepair"), "logoRepair", { assetId: OTHER, pins: Array.from({ length: 33 }, (_, at) => pin(at)) }), 48)).toMatch(/up to 32 pins/);
    expect(whyNot(toggled(NOTHING, "grade"), 3601)).toMatch(/up to 3600 frames/);
    expect(whyNot({ ...toggled(NOTHING, "grade"), range: [0, 3601] }, 9000)).toMatch(/up to 3600 frames/);
    expect(whyNot({ ...toggled(NOTHING, "grade"), range: [10, 3610] }, 9000)).toBeUndefined();
    const own = toggled(NOTHING, "wgsl");
    const { source = "", uniforms = {} } = own.settings.find((one) => one.type === "wgsl") ?? {};
    const named = (name: string) => turned(own, "wgsl", { source: source.replace("zoom: f32", `zoom: f32, ${name}: f32`), uniforms: { ...uniforms, [name]: 1 } });
    expect(whyNot(named("speed"), 48)).toBeUndefined();
    for (const name of ["provider", "vendor", "engine", "costCenticredits", "time"]) expect(whyNot(named(name), 48), name).toMatch(/shader isn’t right/);
    expect(whyNot(turned(own, "wgsl", { source: `${source}// ${"x".repeat(65_536)}` }), 48)).toMatch(/shader isn’t right/);
    const many = Array.from({ length: 32 }, (_, at) => `n${at}`);
    expect(whyNot(turned(own, "wgsl", { source: source.replace("zoom: f32", ["zoom", ...many].map((name) => `${name}: f32`).join(", ")), uniforms: { ...uniforms, ...Object.fromEntries(many.map((name) => [name, 1])) } }), 48)).toMatch(/shader isn’t right/);
  });

  it("are kept for one place each, also when two places show the same file", () => {
    const inCut = { assetId: CLIP, cutId: "c1", sectionId: "a" };
    const keys = [{ assetId: CLIP }, { assetId: CLIP, takeId: "t1" }, inCut, { ...inCut, sectionId: "b" }, { ...inCut, cutId: "c2" }, { ...inCut, assetId: OTHER }].map(draftKey);
    expect(new Set(keys).size).toBe(keys.length);
    // Which shot it is of is only known sometimes, and says nothing about the place.
    expect(draftKey({ ...inCut, shotId: "s" })).toBe(draftKey(inCut));
  });

  it("begin with what the critic saw", () => {
    const words: [string, EffectType][] = [["There are black bars at the top and the bottom.", "wgsl"], ["The label on the jar is misspelled text.", "logoRepair"], ["The steam looks like cotton.", "steamSoften"], ["Her apron is red and not blue.", "colorSwap"], ["The lamp flickers.", "grade"]];
    for (const [note, type] of words) expect(firstFor(note)).toBe(type);
  });

  it("are still there after the drawer or the app was closed", () => {
    const draft = { ...turned(withAll(["wgsl", "grade"]), "wgsl", { source: "// half a tho" }), range: [3, 9] as const };
    keepDraft("one", draft);
    expect(readDraft("one")).toEqual(draft);
    keepDraft("one", null);
    expect(readDraft("one")).toBeUndefined();
    localStorage.setItem("alm.effects.two", "{ not");
    expect(readDraft("two")).toBeUndefined();
  });
});

describe("pins", () => {
  it("are in order, one on a frame, and in between it is on its way", () => {
    const pins = withPin(withPin([pin(10, 0.2)], pin(2)), pin(10, 0.4));
    expect(pins.map(({ frame }) => frame)).toEqual([2, 10]);
    expect(cornersAt(pins, 6)?.[0]?.[0]).toBeCloseTo(0.4);
    expect(cornersAt(pins, 0)).toEqual(pins[0]?.corners);
    expect(cornersAt(pins, 30)).toEqual(pins[1]?.corners);
    expect(cornersAt([], 3)).toBeUndefined();
  });
});

describe("the frame he sees while he turns something", () => {
  const picture = (color: number[]): Picture => ({ width: 32, height: 18, data: Uint8Array.from({ length: 32 * 18 * 4 }, (_, at) => color[at % 4] ?? 255) });
  const at = ({ data }: Picture, x: number, y: number): number[] => [...data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 3)];

  it("is drawn by the worker's own steps, without what only a graphics card can do", async () => {
    const draft = withAll(["blend", "wgsl", "grade", "logoRepair"]);
    const { nodes, output } = stackOf(turned(draft, "grade", { exposure: 1 }), CLIP, { id: CLIP, number: 1 });
    const gray = picture([100, 100, 100, 255]);
    const seen = await drawPreview({ stack: { nodes, output }, frame: 4, fps: 24, pictures: new Map([["clip", gray], ["other", picture([200, 40, 40, 255])], [artName(OTHER), picture([0, 255, 0, 255])]]) });
    const [corner, red, logo] = [at(seen, 1, 1), at(seen, 20, 12), at(seen, 12, 7)];
    expect(corner[0]).toBeGreaterThan(125);
    expect(corner[0]).toBe(corner[1]);
    expect(red[0]).toBeGreaterThan((red[1] ?? 0) + 80);
    expect(logo[1]).toBeGreaterThan(200);
    // Without its picture or its other take, the rest is still there.
    const less = await drawPreview({ stack: { nodes, output }, frame: 4, fps: 24, pictures: new Map([["clip", gray]]) });
    expect(at(less, 12, 7)).toEqual(corner);
    expect(await drawPreview({ stack: stackOf(toggled(NOTHING, "wgsl"), CLIP, { id: CLIP, number: 1 }), frame: 0, fps: 24, pictures: new Map([["clip", gray]]) })).toEqual(gray);
  });

  it("has no effects outside of the frames they are for", async () => {
    const gray = picture([100, 100, 100, 255]);
    const { nodes, output } = stackOf(turned(toggled(NOTHING, "grade"), "grade", { exposure: 1 }), CLIP, { id: CLIP, number: 1 });
    const seen = async (frame: number) => at(await drawPreview({ stack: { nodes, output }, frame, fps: 24, range: [10, 20], pictures: new Map([["clip", gray]]) }), 1, 1)[0];
    expect([await seen(9), await seen(20)]).toEqual([100, 100]);
    expect(await seen(10)).toBeGreaterThan(125);
    expect(await seen(19)).toBeGreaterThan(125);
  });

  it("knows every effect that can be turned on", () => {
    for (const type of ORDER) expect(EFFECTS[type].start().type).toBe(type);
  });
});
