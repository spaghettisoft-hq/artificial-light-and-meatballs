import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Entity } from "../protocol";
import {
  boundaries,
  boxAt,
  buildFilm,
  changedScenes,
  conformFilm,
  type Film,
  filmFromTake,
  locate,
  remapFrame,
  spanOf,
  withGap,
} from ".";

function entities(name: string): Entity[] {
  const path = join(import.meta.dirname, `../../../../fixtures/film/${name}.json`);
  return (JSON.parse(readFileSync(path, "utf8")) as { entities: Entity[] }).entities;
}

const beatId = (n: number): string => `01900000-0000-7000-8000-000300000${String(n).padStart(3, "0")}`;
const shots = entities("shot-spans-beats");
const film = buildFilm(shots);

describe("the take of a shot", () => {
  const at = { projectId: "p", rev: 1, deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" } } as const;
  const recipe = { provider: "x", model: "x", prompt: "", params: {}, referenceAssetIds: [] };
  const file = (id: string, media: "video" | "image"): Entity => ({
    ...at, id, kind: "asset",
    data: { sha256: id, name: id, mime: "", bytes: 1, media, rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {}, frames: 48, fps: 24 },
  });
  const take = (number: number, assetId: string, status: "ready" | "rejected" | "failed" = "ready"): Entity => ({
    ...at, id: `t${number}`, kind: "take", data: { shotId: "shot", number, assetId, recipe, status },
  });
  const parts: Entity[] = [
    { ...at, id: "p", projectId: null, kind: "project", data: { type: "commercial", title: "", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } },
    { ...at, id: "s", kind: "scene", data: { order: "a0", title: "", status: "open", action: "", sound: "" } },
    { ...at, id: "shot", kind: "shot", data: { sceneId: "s", order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 } },
    file("clip", "video"), file("drawing", "image"),
  ];
  const picture = (...takes: Entity[]) => buildFilm([...parts, ...takes]).segments[0]?.picture;

  it("is the newest one that is ready until he picks, in a scene without lines too", () => {
    expect(picture(take(1, "drawing"), take(2, "clip"))).toMatchObject({ type: "video", assetId: "clip" });
    expect(picture(take(1, "drawing"), take(2, "clip", "rejected"))).toMatchObject({ type: "still", assetId: "drawing" });
    expect(picture(take(1, "clip", "failed"))).toMatchObject({ type: "card" });
  });

  it("isn't one with effects that waits for his pick, in the place of footage, of a drawing or of the frame of a scene", () => {
    const waiting = (number: number, assetId: string, more: Record<string, unknown> = {}): Entity => {
      const one = take(number, assetId);
      return one.kind === "take" ? { ...one, data: { ...one.data, recipe: { ...recipe, params: { postfx: { hash: "h", waits: true } } }, ...more } } : one;
    };
    expect(picture(take(1, "drawing"), waiting(2, "clip"))).toMatchObject({ type: "still", assetId: "drawing" });
    expect(picture(take(1, "clip"), waiting(2, "clip2"))).toMatchObject({ type: "video", assetId: "clip" });
    // There was never a take, only the frame that he approved. Neither a clip nor a still takes its place, on a line or without one.
    const framed = parts.map((one): Entity => (one.kind === "scene" ? { ...one, data: { ...one.data, status: "approved", frameAssetId: "frame" } } : one));
    const all = [...framed, file("frame", "image"), file("clip2", "video")];
    const line: Entity = { ...at, id: "b1", kind: "beat", data: { sceneId: "s", order: "a", line: "Here.", action: "", advance: { type: "frames", frames: 24 }, gapFrames: 0, alternates: [] } };
    for (const more of [[], [line]]) {
      for (const one of ["clip", "drawing"]) expect(buildFilm([...all, ...more, waiting(1, one)]).segments[0]?.picture).toMatchObject({ type: "still", assetId: "frame" });
    }
    // His pick is his yes.
    const picked = all.map((one): Entity => (one.kind === "shot" ? { ...one, data: { ...one.data, pickedTakeId: "t1" } } : one));
    expect(buildFilm([...picked, waiting(1, "clip", { status: "picked" })]).segments[0]?.picture).toMatchObject({ type: "video", assetId: "clip" });
  });

  it("moves on a drawn frame as each of its lines says", () => {
    const box = (x: number) => ({ x, y: 0, w: 0.5, h: 0.5 });
    const line = (id: string, x?: number): Entity => ({
      ...at, id, kind: "beat",
      data: { sceneId: "s", order: id, line: id, action: "", advance: { type: "frames", frames: 24 }, gapFrames: 0, alternates: [], ...(x !== undefined && { move: { from: box(x), to: box(0) } }) },
    });
    const lines = [line("b1"), line("b2", 0.2), line("b3", 0.4), line("b4")];
    const spread = parts.map((one): Entity => (one.kind === "shot" ? { ...one, data: { ...one.data, beatIds: lines.map(({ id }) => id) } } : one));
    const shown = buildFilm([...spread, ...lines, take(1, "drawing")]).segments;
    expect(shown.map(({ at: start, picture: one }) => [start, one.type === "still" && one.move?.from.x])).toEqual([[0, 0], [24, 0.2], [48, 0.4], [72, 0]]);
  });

  it("can be left out, to see the shot as it was", () => {
    const [before] = buildFilm([...parts, take(1, "clip")], { takes: { shot: null } }).segments;
    expect(before?.picture.type).toBe("card");
  });
});

describe("finding a place in a film", () => {
  it("knows the scene, beat, shot and segment on every frame", () => {
    for (let frame = 0; frame < film.frames; frame++) {
      const place = locate(film, frame);
      expect(place.segment && place.scene && place.beat, `frame ${frame}`).toBeTruthy();
    }
  });

  it("gives a pause to the beat it comes before", () => {
    const place = locate(film, 40);
    expect(place.beat?.id).toBe(beatId(2));
    expect(place.beatOffset).toBe(-10);
  });

  it("finds a beat's span, and every boundary once", () => {
    expect(spanOf(film, { beatId: beatId(3) })).toEqual({ at: 80, frames: 20 });
    expect(boundaries(film)).toEqual([0, 8, 50, 80, 100, 124, 148]);
  });
});

describe("keeping the playhead through an edit", () => {
  const longer = buildFilm(withGap(shots, beatId(2), 40));

  it("stays on the same frame of the same line when an earlier pause grows", () => {
    expect(remapFrame(film, longer, 85)).toBe(113);
    expect(locate(longer, 113).beatOffset).toBe(locate(film, 85).beatOffset);
  });

  it("does not move when the edit comes later", () => {
    expect(remapFrame(film, longer, 20)).toBe(20);
  });

  it("stays inside a line that got shorter, and in range when everything goes", () => {
    const shorter = shots.map((entity) =>
      entity.kind === "beat" && entity.id === beatId(3)
        ? { ...entity, data: { ...entity.data, advance: { type: "frames" as const, frames: 6 } } }
        : entity,
    );
    expect(remapFrame(film, buildFilm(shorter), 95)).toBe(85);
    expect(remapFrame(film, buildFilm(shots.filter(({ kind }) => kind === "project")), 95)).toBe(0);
  });
});

describe("comparing two cuts", () => {
  const edited = buildFilm(withGap(shots, beatId(2), 40));

  it("marks only the scene that changed", () => {
    expect(changedScenes(film, edited).map(({ change }) => change)).toEqual(["changed", "same"]);
    expect(changedScenes(film, film).every(({ change }) => change === "same")).toBe(true);
  });

  it("marks scenes that came and went", () => {
    const one: Film = buildFilm(shots, { sceneIds: [film.scenes[0]?.id ?? ""] });
    expect(changedScenes(one, film).map(({ change }) => change)).toEqual(["same", "added"]);
    expect(changedScenes(film, one).map(({ change }) => change)).toEqual(["same", "removed"]);
  });

  it("refits the older cut to the newer one's timing, frame for frame", () => {
    const fitted = conformFilm(edited, film);
    expect(fitted.frames).toBe(edited.frames);
    expect(fitted.segments.reduce((sum, { frames }) => sum + frames, 0)).toBe(edited.frames);
    // Scene 2 starts later in the newer cut, and so does its picture in the fitted one.
    const second = edited.scenes[1];
    expect(fitted.segments.find(({ at }) => at === second?.at)?.picture).toEqual(
      film.segments.find(({ at }) => at === film.scenes[1]?.at)?.picture,
    );
  });
});

describe("moves", () => {
  const from = { x: 0, y: 0, w: 1, h: 1 };
  const to = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
  const still = { type: "still" as const, assetId: "a", move: { from, to, ease: "smooth" as const, offset: 0, frames: 48 } };

  it("starts and ends exactly on its boxes, and passes halfway in the middle", () => {
    expect(boxAt(still, 0)).toEqual(from);
    expect(boxAt(still, 48)).toEqual(to);
    expect(boxAt(still, 24).w).toBeCloseTo(0.8);
  });
});

describe("one take on its own", () => {
  it("lasts as long as its file, with its own sound", () => {
    const take = shots.find((entity) => entity.kind === "take");
    const alone = filmFromTake(take?.id ?? "", shots);
    expect(alone?.frames).toBe(240);
    expect(alone?.sounds).toHaveLength(1);
    expect(filmFromTake("missing", shots)).toBeUndefined();
  });
});

describe("a scene with no lines", () => {
  const wordless = (extra: object = {}): Entity[] =>
    entities("take-lengths")
      .filter(({ kind }) => kind !== "beat")
      .map((entity) => (entity.kind === "scene" ? { ...entity, data: { ...entity.data, ...extra } } : entity));

  it("lasts as long as its take", () => {
    // Five seconds, five seconds shot at 30, four seconds, and one that has not been measured.
    expect(buildFilm(wordless()).scenes.map(({ frames }) => frames)).toEqual([120, 120, 96, 72]);
  });

  it("lasts longer when it was asked to, and no shorter than the take", () => {
    expect(buildFilm(wordless({ minFrames: 200 })).scenes[0]?.frames).toBe(200);
    expect(buildFilm(wordless({ minFrames: 12 })).scenes[0]?.frames).toBe(120);
  });
});

describe("a shot added over a line that already has a picked take", () => {
  it("never takes the line, whether the scene is approved or open", () => {
    const shown = buildFilm(entities("picked-takes-win")).segments.map(({ takeId = "" }) => Number(takeId.slice(-2)));
    // Two approved lines on one take, an open one, the earlier of two picks, the earlier of none, a lost file.
    expect(shown).toEqual([1, 3, 6, 8, 10]);
  });
});
