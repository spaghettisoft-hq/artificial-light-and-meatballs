// @vitest-environment node
import { expect, it } from "vitest";
import { buildFilm, type Entity } from "../film";
import type { DataOf, Kind } from "../protocol";
import { Reading } from "../../../worker/src/reading";
import { frozen } from "./first-cut";
import { tighten } from "./tighten";

const FPS = 24;
const entity = <K extends Kind>(kind: K, id: string, data: Partial<DataOf<K>>): Entity =>
  ({ id, kind, projectId: kind === "project" ? null : "p", rev: 1, deleted: false, updatedAt: "2026-12-23T00:00:00Z", updatedBy: { type: "owner", name: "Director" }, data }) as unknown as Entity;
const recipe = { provider: "higgsfield", model: "kling_4_0_flash", prompt: "", params: {}, referenceAssetIds: [] };

/** Two scenes, each with a line of a second and a half, and a clip of three seconds with somebody speaking until `spokenUntil`. */
const film = (ids: string[], over: number | undefined, line: string): Entity[] => [
  entity("project", "p", { type: "commercial", title: "The Talk Show", stage: "production", workspace: "studio", fps: FPS, aspect: "16:9", archived: false }),
  ...ids.flatMap((id, at) => [
    entity("scene", id, { order: `a${at}`, title: id, status: "open", action: "", sound: "" }),
    entity("beat", `${id}-beat`, { sceneId: id, order: "a0", speaker: "Gail", line: id === "one" ? line : `This is ${id}.`, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] }),
    entity("shot", `${id}-shot`, { sceneId: id, order: "a0", beatIds: [`${id}-beat`], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 36 }),
    entity("take", `${id}-take`, { shotId: `${id}-shot`, number: 1, assetId: `${id}-clip`, status: "ready", critic: { why: "", untilMs: id === "one" ? over && over * 1000 : 3000 }, recipe: { ...recipe, lines: [{ beatId: `${id}-beat`, text: `This is ${id}.` }] } }),
    entity("asset", `${id}-clip`, { sha256: id, name: id, mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { peaks: id, sound: id }, frames: 72, fps: FPS }),
  ]),
];
/** Somebody speaks from the start until then, in seconds. */
const speech = (until: number) => ({ perSecond: 100, values: Uint8Array.from({ length: 300 }, (_, index) => (index < until * 100 ? 200 : 2)) });

function cutOf(spokenUntil: number, over: number | undefined, line = "This is one.") {
  const entities = film(["one", "two"], over, line);
  const made = frozen(new Reading(entities), "p", buildFilm(entities, { projectId: "p" }), "cut");
  if (!made) throw new Error("Nothing to cut.");
  const tight = tighten(made.cut, { entities, projectId: "p", fps: FPS, peaks: (id) => (id === "one-clip" ? speech(spokenUntil) : speech(2.9)) });
  return { before: made.cut, tight };
}
const lengths = ({ sections }: { sections: readonly { frames: number }[] }) => sections.map(({ frames }) => frames);

it("ends a clip a moment after the last word, and everything behind it comes sooner", () => {
  const { before, tight } = cutOf(1.5, 1.2);
  expect(lengths(before)).toEqual([72, 72]);
  expect(lengths(tight)).toEqual([48, 72]);
  const takes = tight.mix.tracks.find(({ id }) => id === "takes")?.clips ?? [];
  expect(takes.map(({ at, frames }) => [at, frames])).toEqual([[0, 48], [48, 72]]);
  // The words are on screen while they are said.
  expect(tight.captions?.map(({ text }) => text)).toEqual(["This is one.", "This is two."]);
  expect(tight.captions?.[1]?.at).toBe(48);
});

it("keeps what somebody saw happen after the words, and all of a clip that nobody looked at", () => {
  expect(lengths(cutOf(1.5, 2.6).tight)).toEqual([63, 72]);
  expect(lengths(cutOf(1.5, undefined).tight)).toEqual([72, 72]);
  expect(lengths(cutOf(1.5, 2.9).tight)).toEqual([72, 72]);
});

it("takes the noise of a room for nobody speaking, when nobody speaks", () => {
  // There is sound to the very end, and no line. The look was over after a second and a half.
  const { before, tight } = cutOf(3, 1.5, "");
  expect(lengths(before)[0]).toBe(72);
  expect(lengths(tight)[0]).toBeLessThan(60);
});
