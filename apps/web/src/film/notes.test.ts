// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Film } from "./film";
import { noteFrame, sceneInMind, targetAt } from "./notes";

const LIVE = "project";
const where = { liveId: LIVE, isScene: (id: string) => id !== "title" };

/** Two scenes. The second has a pause of 10 frames and then a line. */
const film = (over: Partial<Film> = {}): Film => ({
  id: LIVE, fps: 24, width: 16, height: 9, frames: 200, segments: [], overlays: [], sounds: [], tracks: [], scores: [], activeScoreId: null,
  duckDb: 0, ducks: [], captions: [], cues: [], media: {},
  scenes: [
    { id: "s1", number: 1, title: "", status: "open", at: 0, frames: 100, tail: 0 },
    { id: "s2", number: 2, title: "", status: "open", at: 100, frames: 100, tail: 0 },
  ],
  beats: [
    { id: "b1", sceneId: "s1", gap: 0, line: "One", at: 0, frames: 100 },
    { id: "b2", sceneId: "s2", gap: 10, line: "Two", at: 110, frames: 90 },
  ],
  shots: [{ id: "shot", sceneId: "s2", at: 110, frames: 90 }],
  ...over,
});
const cut = film({ id: "cut", beats: [], shots: [] });

describe("what a note points at", () => {
  it("knows the scene, the line and the shot of a frame, and comes back to the same frame", () => {
    const target = targetAt(film(), { frame: 130, scope: "frame" }, where);
    expect(target).toEqual({ sceneId: "s2", beatId: "b2", shotId: "shot", start: 20 });
    expect(noteFrame(film(), target, LIVE)).toBe(130);
  });

  it("stays on the brand's ending, which is no scene", () => {
    const ending = film({ frames: 260, scenes: [...film().scenes, { id: "title", number: 3, title: "Outro", status: "open", at: 200, frames: 60, tail: 0 }] });
    const target = targetAt(ending, { frame: 259, scope: "frame" }, where);
    expect(target).toEqual({ start: 259 });
    expect(noteFrame(ending, target, LIVE)).toBe(259);
  });

  it("stays on its moment when something before it gets longer", () => {
    const target = targetAt(film(), { frame: 130, scope: "frame" }, where);
    const longer = film({ beats: [{ id: "b2", sceneId: "s2", gap: 34, line: "Two", at: 134, frames: 90 }] });
    expect(noteFrame(longer, target, LIVE)).toBe(154);
  });

  it("belongs to the scene in the silence before a line", () => {
    const target = targetAt(film(), { frame: 104, scope: "frame" }, where);
    expect(target).toEqual({ sceneId: "s2", start: 4 });
    expect(noteFrame(film(), target, LIVE)).toBe(104);
  });

  it("covers a line, a scene, or the part he marked", () => {
    expect(targetAt(film(), { frame: 130, scope: "line" }, where)).toMatchObject({ beatId: "b2", start: 0, end: 90 });
    expect(targetAt(film(), { frame: 130, scope: "scene" }, where)).toEqual({ sceneId: "s2", start: 0, end: 100 });
    expect(targetAt(film(), { frame: 130, scope: "frame", range: { at: 120, frames: 30 } }, where)).toEqual({ sceneId: "s2", start: 20, end: 50 });
  });

  it("counts from the start of a cut, and never names a part that is not a scene", () => {
    const region = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
    expect(targetAt(cut, { frame: 130, scope: "frame", region }, where)).toEqual({ cutId: "cut", sceneId: "s2", start: 130, region });
    const [first] = cut.scenes;
    const titled = first ? { ...cut, scenes: [{ ...first, id: "title" }] } : cut;
    expect(targetAt(titled, { frame: 5, scope: "frame" }, where)).toEqual({ cutId: "cut", start: 5 });
  });

  it("has no frame in another film, or when it is about all of it", () => {
    expect(noteFrame(film(), { cutId: "cut", start: 4 }, LIVE)).toBeUndefined();
    expect(noteFrame(cut, { sceneId: "s1", start: 4 }, LIVE)).toBeUndefined();
    expect(noteFrame(film(), {}, LIVE)).toBeUndefined();
    expect(noteFrame(film(), { sceneId: "gone", start: 4 }, LIVE)).toBeUndefined();
  });
});

describe("the scene a verdict is about", () => {
  it("is still the last one in the first moment of the next, but only while it plays", () => {
    expect(sceneInMind(film(), 105, true)?.id).toBe("s1");
    expect(sceneInMind(film(), 105, false)?.id).toBe("s2");
    expect(sceneInMind(film(), 113, true)?.id).toBe("s2");
    expect(sceneInMind(film(), 3, true)?.id).toBe("s1");
  });
});
