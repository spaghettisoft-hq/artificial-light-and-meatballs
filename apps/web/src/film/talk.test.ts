// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DataOf, Entity } from "../protocol";
import { buildFilm, clickAt, clicksOf, leadAt, paceOf } from ".";

const by = { type: "owner", name: "Director" } as const;
const entity = <K extends Entity["kind"]>(kind: K, id: string, data: DataOf<K>): Entity =>
  // The kind and its data are paired by the type parameter.
  ({ id, kind, projectId: "p", rev: 1, data, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: by }) as Entity;
const project = entity("project", "p", { type: "presentation", title: "", stage: "writing", workspace: "studio", fps: 24, aspect: "16:9", archived: false });
const scene = (id: string, more: Partial<DataOf<"scene">> = {}) => entity("scene", id, { order: id, title: "", status: "open", action: "", sound: "", ...more });
const beat = (id: string, sceneId: string, line: string, more: Partial<DataOf<"beat">> = {}) =>
  entity("beat", id, { sceneId, order: id, line, action: "", advance: { type: "cue" }, gapFrames: 0, alternates: [], ...more });
const picture = (id: string) =>
  entity("asset", id, { sha256: id, name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} });
const clip = (id: string, frames: number) =>
  entity("asset", id, { sha256: id, name: id, mime: "video/mp4", bytes: 1, media: "video", frames, fps: 24, rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} });
const take = (sceneId: string, assetId: string, beatIds: string[]): Entity[] => [
  entity("shot", `shot-${assetId}`, { sceneId, order: "a0", beatIds, title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24, pickedTakeId: `take-${assetId}` }),
  entity("take", `take-${assetId}`, { shotId: `shot-${assetId}`, number: 1, assetId, status: "picked", recipe: { provider: "x", model: "", prompt: "", params: {}, referenceAssetIds: [] } }),
];
const film = (...entities: Entity[]) => buildFilm([project, ...entities]);
const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");

describe("a talk", () => {
  it("puts every line in one slide, in script order", () => {
    const made = film(scene("s1"), scene("s2"), beat("b1", "s1", "One."), beat("b2", "s1", "Two,", { advance: { type: "auto" } }), beat("b3", "s1", "and three."), beat("b4", "s2", "Four."));
    const clicks = clicksOf(made);
    expect(clicks.map(({ id, beats }) => [id, beats.map((each) => each.id)])).toEqual([["b1", ["b1"]], ["b3", ["b2", "b3"]], ["b4", ["b4"]]]);
    clicks.forEach(({ at, frames }, index) => {
      expect(clickAt(clicks, at)).toBe(index);
      expect(clickAt(clicks, at + frames - 1)).toBe(index);
    });
  });

  it("shows a slide at once, however long the pause written before its line", () => {
    const [, second] = clicksOf(film(scene("s1"), beat("b1", "s1", "One."), beat("b2", "s1", "Two.", { gapFrames: 48 })));
    expect(second?.at).toBe(24 + 48);
  });

  it("waits on a picture nobody speaks over", () => {
    const made = film(scene("s1", { frameAssetId: "a" }), scene("s2"), beat("b1", "s2", "So."), picture("a"));
    expect(clicksOf(made).map(({ id }) => id)).toEqual(["s1", "b1"]);
    expect(made.cues[0]?.at).toBe(47);
  });

  it("holds its pictures still, and shows a heading instead of his words", () => {
    const made = film(scene("s1", { frameAssetId: "a" }), scene("s2", { title: "Why now" }), beat("b1", "s1", "One."), beat("b2", "s2", "Because."), beat("b3", "s2", "And so."), picture("a"));
    expect(made.segments.map(({ picture: shown }) => shown)).toEqual([
      { type: "still", assetId: "a", fit: "contain" },
      { type: "card", template: "title", text: { title: "Why now" } },
    ]);
  });

  it("plays a clip to its end, however little is said over it", () => {
    const made = film(scene("s1"), beat("b1", "s1", "Watch."), beat("b2", "s1", "This."), beat("b3", "s1", "See?"), ...take("s1", "v", ["b1", "b2"]), clip("v", 200));
    expect(made.beats.map(({ frames }) => frames)).toEqual([24, 176, 24]);
    const [first, second] = made.segments;
    expect([first?.picture, first?.frames]).toEqual([{ type: "video", assetId: "v", in: 0, fit: "cover" }, 200]);
    expect(second?.picture.type).toBe("card");
  });

  it("plays a clip in a scene without a word", () => {
    const made = film(scene("s1"), ...take("s1", "v", []), clip("v", 200));
    expect(made.frames).toBe(200);
    expect(made.cues).toEqual([{ at: 199 }]);
  });
});

describe("the pace of a talk", () => {
  const made = film(scene("s1"), beat("b1", "s1", words(140)), beat("b2", "s1", words(70)), beat("b3", "s1", "Hush.", { speaker: "On screen" }));
  const clicks = clicksOf(made);

  it("follows his speed, or the length he aims for", () => {
    expect(paceOf(made, clicks, 140)).toEqual({ starts: [0, 60, 90], seconds: 93 });
    expect(paceOf(made, clicks, 140, 186 * 24).starts).toEqual([0, 120, 180]);
  });

  it("says nothing while he is on the slide he should be on", () => {
    const pace = paceOf(made, clicks, 140);
    expect([leadAt(pace, 0, 0), leadAt(pace, 0, 59), leadAt(pace, 1, 60)]).toEqual([0, 0, 0]);
    expect(leadAt(pace, 0, 75)).toBe(-15);
    expect(leadAt(pace, 1, 40)).toBe(20);
  });
});
