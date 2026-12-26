import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectFilm } from "../../player/project/project-film";
import type { Mix, Section } from "../../protocol";
import type { Store } from "../../store";
import { openFilm, PROJECT, settled } from "../../test/film";
import type { FakeStudio } from "../../test/studio";
import { cutsOf, makeCut, saveEdit } from "../actions";
import { type Cut, type Edit, lengthOf } from "../edit/shots";
import { makeVersion, newsFrom } from "./child";
import { familyOf, headingOf, isSameKind, labelOf, shortOf, sourceFor } from "./names";
import { makeShort, rangeIn, sceneSpans, sliceEdit, suggestShorts } from "./shorts";
import { variantsFor } from "./Versions";

const BOX = { x: 0, y: 0, w: 1, h: 1 };
const piece = (assetId: string, at: number, frames: number, more = {}) => ({ assetId, at, in: 0, frames, gainDb: 0, fadeIn: 0, fadeOut: 0, ...more });
const track = (role: Mix["tracks"][number]["role"], ...clips: ReturnType<typeof piece>[]) => ({ id: role, role, name: role, clips, gainDb: -3, muted: false, solo: false });

/** Every kind of thing a cut can have in it, 240 frames long. */
const film: Edit = {
  sections: [
    { id: "clip", type: "clip", assetId: "one", sceneId: "s1", in: 100, frames: 60, fit: "contain", muted: true, focus: { x: 0.2, y: 0.5 } },
    { id: "held", type: "clip", assetId: "two", sceneId: "s1", in: 7, frames: 40, fit: "cover", muted: true, hold: true },
    { id: "still", type: "still", assetId: "three", sceneId: "s2", frames: 80, move: { from: BOX, to: { ...BOX, w: 0.5 } } },
    { id: "card", type: "card", frames: 60, template: "end", text: { title: "Wait for it." } },
  ],
  mix: {
    tracks: [track("voice", piece("v1", 10, 50, { in: 5, fadeIn: 4, fadeOut: 6 }), piece("v2", 150, 40)), track("music", piece("bed", 0, 240, { fadeIn: 12, fadeOut: 24 }))],
    scores: [{ id: "a", name: "A", assetId: "song", rights: "temp" }], activeScoreId: "a", duckDb: -12, targetLufs: -14, stops: [{ at: 20, frames: 30 }, { at: 170, frames: 30 }],
  },
  signs: [{ id: "sign", at: 0, frames: 240, template: "clock", text: { time: "10:00" } }],
  captions: [{ id: "k1", at: 10, frames: 50, text: "One" }, { id: "k2", at: 150, frames: 40, text: "Two" }],
};

/** What the studio refuses a cut for, in `Cut::check` of `crates/core`, and what a frame can't be. */
function check(edit: Edit): void {
  const end = lengthOf(edit);
  const frames = (value: number) => expect(Number.isInteger(value) && value >= 0, String(value)).toBe(true);
  for (const section of edit.sections) {
    frames(section.frames);
    expect(section.frames).toBeGreaterThan(0);
    if (section.type === "clip") frames(section.in);
    const move = section.type === "still" ? section.move : undefined;
    expect(move === undefined || (move.offset === undefined) === (move.frames === undefined)).toBe(true);
    if (move?.offset !== undefined && move.frames !== undefined) expect(move.frames > 0 && move.offset <= move.frames).toBe(true);
  }
  for (const { at, frames: length, ...rest } of [...edit.mix.tracks.flatMap(({ clips }) => clips), ...(edit.mix.stops ?? []), ...(edit.signs ?? []), ...(edit.captions ?? [])]) {
    frames(at);
    expect(length).toBeGreaterThan(0);
    expect(at + length).toBeLessThanOrEqual(end);
    if ("in" in rest) frames(Number(rest.in));
  }
}

describe("a part of a film", () => {
  it("cuts pictures, sound and words on the very frames he chose", () => {
    const part = sliceEdit(film, 30, 185);
    check(part);
    expect(lengthOf(part)).toBe(155);
    expect(part.sections).toEqual([
      { id: "clip", type: "clip", assetId: "one", sceneId: "s1", in: 130, frames: 30, fit: "cover", muted: true, focus: { x: 0.2, y: 0.5 } },
      // Its first frame is held, so there is no later one to begin with.
      film.sections[1],
      film.sections[2],
      { ...film.sections[3], frames: 5 },
    ]);
    const [voice, music] = part.mix.tracks;
    expect(voice?.clips).toEqual([piece("v1", 0, 30, { in: 25, fadeOut: 6 }), piece("v2", 120, 35)]);
    expect(music?.clips).toEqual([piece("bed", 0, 155, { in: 30 })]);
    expect(voice?.gainDb).toBe(-3);
    expect(part.mix.stops).toEqual([{ at: 0, frames: 20 }, { at: 140, frames: 15 }]);
    expect(part.signs).toEqual([{ ...film.signs?.[0], at: 0, frames: 155 }]);
    expect(part.captions?.map(({ id, at, frames }) => [id, at, frames])).toEqual([["k1", 0, 30], ["k2", 120, 35]]);
    expect(part.mix.scores).toEqual(film.mix.scores);
  });

  it("leaves a camera move at its own pace", () => {
    const [still] = sliceEdit(film, 120, 160).sections;
    expect(still).toMatchObject({ frames: 40, move: { offset: 20, frames: 80 } });
    const [again] = sliceEdit(sliceEdit(film, 120, 160), 10, 30).sections;
    expect(again).toMatchObject({ frames: 20, move: { offset: 30, frames: 80 } });
  });

  it("makes something that the studio takes from any frames of any film", () => {
    for (let from = 0; from < 240; from += 7) for (let to = from + 1; to <= 240; to += 11) {
      const part = sliceEdit(film, from, to);
      check(part);
      expect(lengthOf(part)).toBe(to - from);
    }
    const before = structuredClone(film);
    expect({ ...sliceEdit(film, 0, 240), sections: film.sections }).toEqual(film);
    expect(film).toEqual(before);
  });

  it("needs at least one frame of the film", () => {
    for (const [from, to] of [[10, 10], [20, 10], [240, 300], [-20, 0], [Number.NaN, 10]] as const) expect(() => sliceEdit(film, from, to)).toThrow(RangeError);
    expect(rangeIn(film, { fromFrame: -5, toFrame: 900 })).toEqual({ fromFrame: 0, toFrame: 240 });
    expect(rangeIn(film, { fromFrame: 9.6, toFrame: 20.4 })).toEqual({ fromFrame: 10, toFrame: 20 });
  });
});

describe("suggested Shorts", () => {
  const FPS = 24;
  const scene = (id: string, seconds: number): Section => ({ id: `shot-${id}`, type: "still", assetId: id, sceneId: id, frames: seconds * FPS });
  const talking = (sections: Section[], ...lines: [from: number, seconds: number][]): Edit => ({
    sections, mix: { tracks: [track("voice", ...lines.map(([from, seconds], index) => piece(`v${index}`, from * FPS, seconds * FPS)))], scores: [], duckDb: -12, targetLufs: -14 },
  });
  const seconds = (edit: Edit) => suggestShorts(edit, FPS).map(({ fromFrame, toFrame }) => [fromFrame / FPS, toFrame / FPS]);

  it("are apart from each other, a good length, and the same every time", () => {
    const edit = talking(["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => scene(id, 15)), [0, 12], [31, 10], [62, 12], [91, 5], [105, 14]);
    const found = suggestShorts(edit, FPS);
    expect(found).toHaveLength(3);
    for (const [index, { fromFrame, toFrame }] of found.entries()) {
      expect((toFrame - fromFrame) / FPS).toBeGreaterThanOrEqual(10);
      expect((toFrame - fromFrame) / FPS).toBeLessThanOrEqual(45);
      expect(fromFrame).toBeGreaterThanOrEqual(found[index - 1]?.toFrame ?? 0);
    }
    expect(found.map(({ label, sceneIds, reason }) => [label, sceneIds, reason])).toContainEqual(["Scene 8", ["h"], "It opens on a line, and somebody talks for 14 of its 15 seconds."]);
    expect(suggestShorts(structuredClone(edit), FPS)).toEqual(found);
  });

  it("are the scenes themselves when the film is hardly longer than a Short", () => {
    const edit = talking([scene("a", 5), scene("b", 4), scene("c", 6), scene("d", 3)], [5, 3], [15, 3]);
    expect(seconds(edit)).toEqual([[5, 9], [9, 15], [15, 18]].filter(([from]) => from !== 9).concat([[0, 5]]).sort((a, b) => a[0]! - b[0]!));
    expect(seconds(talking([scene("a", 20)], [2, 3]))).toEqual([[0, 20]]);
  });

  it("are cut out of a long scene without biting off a line", () => {
    const edit = talking([scene("a", 180)], [0, 8], [10, 8], [60, 9], [72, 9], [120, 9], [131, 9]);
    const found = seconds(edit);
    expect(found).toHaveLength(3);
    for (const [from = 0, to = 0] of found) for (const [start, length] of [[0, 8], [10, 8], [60, 9], [72, 9], [120, 9], [131, 9]] as const) {
      const isCut = (at: number) => at > start && at < start + length;
      expect([isCut(from), isCut(to)]).toEqual([false, false]);
    }
    expect(suggestShorts(talking([scene("a", 180)]), FPS)[0]).toMatchObject({ label: "Part of scene 1", reason: "Nobody talks, so it works with the sound off." });
  });

  it("are found in one long scene that nobody talks in, right up to its end", () => {
    const silent = (length: number) => talking([scene("a", length)]);
    expect(seconds(silent(60))).toEqual([[0, 20], [20, 40], [40, 60]]);
    expect(seconds(silent(75))).toEqual([[0, 25], [25, 50], [50, 75]]);
    expect(seconds(silent(90))).toEqual([[0, 30], [30, 60], [60, 90]]);
    for (const length of [46, 47, 60, 75, 89, 90, 91, 100, 110, 180]) {
      const found = suggestShorts(silent(length), FPS);
      expect(found, String(length)).toHaveLength(3);
      for (const [index, { fromFrame, toFrame }] of found.entries()) {
        expect([fromFrame, toFrame].every(Number.isInteger)).toBe(true);
        expect(fromFrame).toBeGreaterThanOrEqual(found[index - 1]?.toFrame ?? 0);
        expect(toFrame).toBeLessThanOrEqual(length * FPS);
        expect(toFrame - fromFrame).toBeGreaterThanOrEqual(10 * FPS);
        expect(toFrame - fromFrame).toBeLessThanOrEqual(45 * FPS);
      }
    }
    // Next to other scenes, its last seconds count too.
    const beside = suggestShorts(talking([scene("a", 50), scene("b", 5), scene("c", 80)]), FPS);
    expect(beside.some(({ toFrame }) => toFrame === 50 * FPS)).toBe(true);
  });

  it("has nothing for an empty film", () => {
    expect(suggestShorts(talking([]), FPS)).toEqual([]);
    expect(sceneSpans({ sections: [scene("a", 1), scene("b", 1), scene("a", 1)] }).map(({ id }) => id)).toEqual(["a", "b", "a"]);
  });
});

describe("a Short in its family", () => {
  let store: Store;
  let studio: FakeStudio;
  let player: ProjectFilm;
  const get = (id: string | null | undefined) => store.get("cut", id ?? undefined) as Cut;
  const cuts = () => cutsOf(store, PROJECT);
  const family = (id: string | null) => familyOf(get(id), cuts()).map((each) => each.id);

  beforeEach(async () => {
    const beat = { advance: { type: "frames" as const, frames: 240 } };
    ({ store, studio } = await openFilm([{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "It is not ready.", ...beat }] }, { id: "s2", title: "Table", beats: [{ id: "b2", line: "Now it is.", ...beat }] }]));
    player = new ProjectFilm(store, PROJECT);
  });
  afterEach(async () => {
    player.dispose();
    await settled(store);
    store.close();
  });

  const approve = (id: string | null) => store.change("Approve", (tx) => tx.patch("cut", id ?? "", { status: "approved" }));
  const reframe = (id: string | null) => {
    const { data } = get(id);
    return saveEdit(store, get(id), "Frame a shot", { ...data, sections: data.sections.map((section) => (section.type === "card" ? { ...section, text: { ...section.text, title: "Framed" } } : { ...section, focus: { x: 0.1, y: 0.5 } })) }).cutId;
  };

  it("is taken from an approved film in one step, and the film doesn't change", async () => {
    const id = makeCut(store, player);
    await settled(store);
    await studio.write({ label: "Rendered", ops: [{ op: "patch", id: id ?? "", baseRev: get(id).rev, patch: { renderAssetId: "wide", soundCheck: { at: "2026-12-22T09:00:00Z" }, targetFrames: 480, status: "approved" } }] });
    for (let tries = 0; tries < 100 && !get(id).data.renderAssetId; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
    const before = structuredClone(get(id));
    const steps = store.steps.length;
    const made = makeShort(store, get(id), { fromFrame: 100, toFrame: 300 });
    expect(store.steps).toHaveLength(steps + 1);
    expect(get(made).data).toMatchObject({ name: "Short 1", status: "draft", clip: { fromFrame: 100, toFrame: 300 }, parentId: id, versionOf: id, format: { width: 1080, height: 1920, fps: 24 }, basis: { [id ?? ""]: before.rev } });
    for (const field of ["renderAssetId", "soundCheck", "targetFrames"]) expect(get(made).data).not.toHaveProperty(field);
    expect(lengthOf(get(made).data)).toBe(200);
    await settled(store);
    expect(get(id)).toEqual(before);
    // What the studio has now is what was sent.
    expect(studio.entities.get(made ?? "")?.data).toMatchObject({ clip: { fromFrame: 100, toFrame: 300 } });
    expect(makeShort(store, get(id), { fromFrame: 300, toFrame: 300 })).toBeNull();
    expect(makeShort(store, get(made), { fromFrame: 0, toFrame: 24 })).toBeNull();
  });

  it("stands beside the others, and beside the 9:16 of the whole film", () => {
    const id = makeCut(store, player);
    const late = makeShort(store, get(id), { fromFrame: 240, toFrame: 480 });
    const early = makeShort(store, get(id), { fromFrame: 0, toFrame: 240 });
    expect(get(early).data.name).toBe("Short 2");
    expect(family(id)).toEqual([id, early, late]);
    // Three Shorts in 9:16 are no 9:16 of the film.
    expect(sourceFor(get(id), { shape: "9:16" }, cuts())?.id).toBe(id);
    const tall = makeVersion(store, get(id), { shape: "9:16" }, cuts());
    expect(get(tall).data).not.toHaveProperty("clip");
    expect(family(late)).toEqual([id, tall, early, late]);
    expect(sourceFor(get(id), { shape: "9:16" }, cuts())).toBeUndefined();
    const again = makeShort(store, get(id), { fromFrame: 100, toFrame: 200 });
    expect(family(id)).toEqual([id, tall, early, again, late]);
    expect(familyOf(get(id), cuts()).map((each) => labelOf(each, get(id)))).toEqual(["16:9", "9:16", "Short 0:00–0:10", "Short 0:04–0:08", "Short 0:10–0:20"]);
    expect([isSameKind(get(early), get(late), cuts()), isSameKind(get(early), get(tall), cuts()), isSameKind(get(early), get(early))]).toEqual([false, false, true]);
    // The same frames of another cut are another Short.
    const fromTall = makeShort(store, get(tall), { fromFrame: 0, toFrame: 240 });
    expect(get(fromTall).data).toMatchObject({ parentId: tall, versionOf: id });
    expect(family(id)).toContain(early);
    expect(family(id)).toContain(fromTall);
    expect(shortOf(get(id), { fromFrame: 0, toFrame: 240 }, cuts())?.id).toBe(early);
    expect(shortOf(get(id), { fromFrame: 0, toFrame: 239 }, cuts())).toBeUndefined();
  });

  it("goes on in a new cut once it is approved, which takes the place of the old one", () => {
    const id = makeCut(store, player);
    const early = makeShort(store, get(id), { fromFrame: 0, toFrame: 240, name: "Short 1, Kitchen" });
    const late = makeShort(store, get(id), { fromFrame: 240, toFrame: 480 });
    approve(early);
    const before = structuredClone(get(early).data);
    const next = reframe(early);
    expect(next).not.toBe(early);
    expect(get(next).data).toMatchObject({ name: "Short 1, Kitchen", status: "draft", parentId: early, versionOf: id, clip: { fromFrame: 0, toFrame: 240 } });
    expect(get(early).data).toEqual(before);
    expect(family(id)).toEqual([id, next, late]);
    expect(isSameKind(get(early), get(next), cuts())).toBe(true);
    // Once more, from the second one.
    approve(next);
    const third = reframe(next);
    expect(family(id)).toEqual([id, third, late]);
    expect(isSameKind(get(early), get(third), cuts())).toBe(true);
  });

  it("gets its other shapes from the one he is on, with what he did to it last", () => {
    const id = makeCut(store, player);
    const short = makeShort(store, get(id), { fromFrame: 0, toFrame: 240 });
    const square = makeVersion(store, get(short), { shape: "1:1" }, cuts());
    approve(short);
    const next = reframe(short);
    expect(get(next).data.number).toBeGreaterThan(get(square).data.number);
    const wide = makeVersion(store, get(next), { shape: "16:9" }, cuts());
    expect(get(wide).data).toMatchObject({ name: "Short 1, 16:9", parentId: next, versionOf: id, clip: { fromFrame: 0, toFrame: 240 }, format: { width: 1920, height: 1080 } });
    expect(get(next).data.sections.length).toBeGreaterThan(0);
    expect(get(wide).data.sections).toEqual(get(next).data.sections);
    expect(get(wide).data.sections).not.toEqual(get(square).data.sections);
    expect(family(id)).toEqual([id, square, next, wide]);
  });

  it("says only its own shape in its name, whatever it was made from", () => {
    const id = makeCut(store, player);
    const short = makeShort(store, get(id), { fromFrame: 0, toFrame: 240, name: "Short 1, Kitchen" });
    const square = makeVersion(store, get(short), { shape: "1:1" }, cuts());
    expect(get(square).data.name).toBe("Short 1, Kitchen, 1:1");
    const wide = makeVersion(store, get(square), { shape: "16:9" }, cuts());
    expect(get(wide).data).toMatchObject({ name: "Short 1, Kitchen, 16:9", parentId: square });
  });

  it("has shapes of its own, no other lengths, and no news from the film", () => {
    const id = makeCut(store, player);
    const short = makeShort(store, get(id), { fromFrame: 0, toFrame: 240 });
    expect(variantsFor(get(short), cuts()).map(({ title }) => title)).toEqual(["Make a 1:1", "Make a 16:9"]);
    const square = makeVersion(store, get(short), { shape: "1:1" }, cuts());
    expect(get(square).data).toMatchObject({ name: "Short 1, 1:1", clip: { fromFrame: 0, toFrame: 240 }, format: { width: 1080, height: 1080 } });
    expect(lengthOf(get(square).data)).toBe(240);
    expect(family(id)).toEqual([id, short, square]);
    expect(labelOf(get(square), get(id))).toBe("Short 0:00–0:10 1:1");
    expect(headingOf(get(square), cuts())).toBe("Short 1, 1:1");
    expect(sourceFor(get(id), { shape: "1:1" }, cuts())?.id).toBe(id);
    const { data } = get(id);
    const newer = { ...get(id), rev: 9, data: { ...data, sections: data.sections.slice(1) } };
    expect(newsFrom(data, newer, get(short))).toBeNull();
  });
});
