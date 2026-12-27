import { describe, expect, it } from "vitest";
import type { Entity } from "../../film";
import { boxAt, buildFilm, filmFromCut, type StillPicture } from "../../film";
import type { DataOf, Mix, Section } from "../../protocol";
import { cutRoomFilm } from "./film";
import { freeze } from "./freeze";
import { linesOf } from "./lines";
import { cutOnBeats, movedCuts, tempoForEnd } from "./beats";
import { addEffect, addScore, addStop, chooseScore, setLevel, setStops } from "./mix";
import { insert, insertFile, move, moveBehind, remove, replaceFile, roll, rollRange, setPause, split, swap, trim, trimRange, trimTo } from "./moves";
import { type Cut, type Edit, lengthOf, type SoundPiece } from "./shots";

const FPS = 24;
const asset = (over: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({
  sha256: "a", name: "clip.mp4", mime: "video/mp4", bytes: 1, media: "video", frames: 240, fps: FPS, rights: "cleared", origin: "upload",
  silentOnly: false, workspace: "studio", tags: [], derived: {}, ...over,
});
const clip = (id: string, assetId: string, start: number, frames: number): Section => ({ id, type: "clip", assetId, in: start, frames, fit: "cover", muted: true });
const still = (id: string, frames: number): Section => ({ id, type: "still", assetId: "picture", frames });
const piece = (assetId: string, at: number, frames: number, start = 0): SoundPiece => ({ assetId, at, in: start, frames, gainDb: 0, fadeIn: 0, fadeOut: 0 });
const track = (id: string, role: Mix["tracks"][number]["role"], clips: SoundPiece[]) => ({ id, role, name: id, clips, gainDb: 0, muted: false, solo: false });
const cut = (sections: Section[], tracks: Mix["tracks"] = []): Edit => ({ sections, mix: { tracks, scores: [], duckDb: -12, targetLufs: -14 } });
const at = (edit: Edit, id: string) => edit.mix.tracks.find((each) => each.id === id)?.clips.map((each) => [each.at, each.in, each.frames]);
const lengths = (edit: Edit) => edit.sections.map(({ id, frames }) => [id, frames]);

/** Two stills with a voice each, and a take that speaks for itself. */
const film = cut(
  [still("a", 48), still("b", 48), clip("c", "take", 10, 48)],
  [track("voices", "voice", [piece("v1", 0, 40), piece("v2", 60, 30)]), track("takes", "dialogue", [piece("take", 96, 48, 10)]), track("bed", "effects", [piece("bed", 0, 144)])],
);

describe("trimming", () => {
  it("moves everything after a shorter shot up, and never bites a word", () => {
    const next = trim(film, "a", "tail", 12);
    expect(lengths(next)).toEqual([["a", 36], ["b", 48], ["c", 48]]);
    // The first line runs on over the next picture.
    expect(at(next, "voices")).toEqual([[0, 0, 40], [48, 0, 30]]);
    expect(at(next, "takes")).toEqual([[84, 10, 48]]);
    expect(at(next, "bed")).toEqual([[0, 0, 36], [36, 48, 96]]);
  });

  it("cuts a take's own sound with its picture, and gives both back", () => {
    const shorter = trim(film, "c", "head", 6);
    expect(shorter.sections[2]).toMatchObject({ in: 16, frames: 42 });
    expect(at(shorter, "takes")).toEqual([[96, 16, 42]]);
    const back = trim(shorter, "c", "head", -6);
    expect(back.sections).toEqual(film.sections);
    expect(at(back, "takes")).toEqual(at(film, "takes"));
    expect(at(trim(film, "c", "tail", -10), "takes")).toEqual([[96, 10, 58]]);
  });

  it("stops where the file does", () => {
    const assetOf = () => asset({ frames: 60 });
    expect(trimRange(film, "c", "tail", FPS, assetOf)).toEqual([-2, 42]);
    expect(trimRange(film, "c", "head", FPS, assetOf)).toEqual([-10, 42]);
    expect(trimRange(film, "a", "tail", FPS, assetOf)[0]).toBe(Number.NEGATIVE_INFINITY);
  });

  it("makes a shot begin or end on the frame he stopped at", () => {
    expect(lengths(trimTo(film, 20, "tail"))[0]).toEqual(["a", 21]);
    expect(lengths(trimTo(film, 58, "head"))[1]).toEqual(["b", 38]);
  });
});

describe("pauses", () => {
  it("knows the silence before each line, as far back as the shot on screen", () => {
    expect(linesOf(film).map(({ assetId, gap }) => [assetId, gap])).toEqual([["v1", 0], ["v2", 12], ["take", 6]]);
  });

  it("holds the shot for longer and moves only what comes after", () => {
    const [, second] = linesOf(film);
    const next = setPause(film, second?.id ?? "", 24);
    expect(lengths(next)).toEqual([["a", 48], ["b", 60], ["c", 48]]);
    expect(at(next, "voices")).toEqual([[0, 0, 40], [72, 0, 30]]);
    expect(at(next, "takes")).toEqual([[108, 10, 48]]);
    expect(at(setPause(next, linesOf(next)[1]?.id ?? "", 12), "voices")).toEqual(at(film, "voices"));
  });

  it("holds the shot before when the line starts with its own picture", () => {
    const take = linesOf(film)[2]?.id ?? "";
    expect(lengths(setPause(film, take, 18))).toEqual([["a", 48], ["b", 60], ["c", 48]]);
    expect(lengths(setPause(film, take, 0))).toEqual([["a", 48], ["b", 42], ["c", 48]]);
  });
});

describe("rearranging", () => {
  it("brings each shot's lines and sound along", () => {
    const next = move(film, "b", 0);
    expect(next.sections.map(({ id }) => id)).toEqual(["b", "a", "c"]);
    expect(at(next, "voices")).toEqual([[12, 0, 30], [48, 0, 40]]);
    expect(at(next, "bed")).toEqual([[0, 48, 48], [48, 0, 48], [96, 96, 48]]);
    expect(move(next, "a", 0)).toEqual(film);
  });

  it("puts a shot behind its neighbor, wherever that is by now", () => {
    const ids = (edit: Edit) => edit.sections.map(({ id }) => id).join("");
    expect(ids(moveBehind(film, "a", "b", 1))).toBe("bac");
    expect(ids(moveBehind(film, "c", undefined, 0))).toBe("cab");
    expect(ids(moveBehind(move(film, "b", 2), "a", "b", 1))).toBe("cba");
    expect(ids(moveBehind(remove(film, "b"), "a", "b", 1))).toBe("ca");
    expect(moveBehind(film, "gone", "b", 1)).toBe(film);
  });

  it("closes the gap after a shot is taken out", () => {
    const next = remove(film, "b");
    expect(lengthOf(next)).toBe(96);
    expect(at(next, "voices")).toEqual([[0, 0, 40]]);
    expect(at(next, "takes")).toEqual([[48, 10, 48]]);
  });

  it("splits without changing what plays, and puts in something new", () => {
    const next = split(film, 110);
    expect(next.sections.map((each) => [each.frames, "in" in each ? each.in : null])).toEqual([[48, null], [48, null], [14, 10], [34, 24]]);
    expect(next.mix).toEqual(film.mix);
    const longer = insert(film, 1, still("new", 24));
    expect(at(longer, "voices")).toEqual([[0, 0, 40], [84, 0, 30]]);
  });

  it("shows another take in the same place, with its own sound", () => {
    const next = swap(film, "c", "other", asset({ frames: 100 }), FPS);
    expect(next.sections[2]).toMatchObject({ id: "c", assetId: "other", in: 10, frames: 48 });
    expect(next.mix.tracks[1]?.clips).toEqual([piece("other", 96, 48, 10)]);
    expect(at(swap(film, "c", "quiet", asset({ silentOnly: true }), FPS), "takes")).toEqual([]);
  });

  it("fades a swapped half only where the sound began and ended", () => {
    const faded = { ...film, mix: { ...film.mix, tracks: [track("takes", "dialogue", [{ ...piece("take", 96, 48, 10), fadeIn: 24, fadeOut: 12 }])] } };
    const halves = split(faded, 120);
    const [first = "", second = ""] = halves.sections.slice(2).map(({ id }) => id);
    const fades = (edit: Edit) => edit.mix.tracks[0]?.clips.map(({ assetId, fadeIn, fadeOut }) => [assetId, fadeIn, fadeOut]);
    expect(fades(swap(halves, second, "other", asset(), FPS))).toEqual([["take", 24, 0], ["other", 0, 12]]);
    expect(fades(swap(halves, first, "other", asset(), FPS))).toEqual([["other", 24, 0], ["take", 0, 12]]);
    expect(fades(swap(faded, "c", "other", asset(), FPS))).toEqual([["other", 24, 12]]);
  });

  it("shows another version of the same clip, and keeps all that he did to it", () => {
    const section: Section = { ...clip("c", "take", 10, 48), fit: "contain", muted: false, hold: true, focus: { x: 0.2, y: 0.8 }, sceneId: "kitchen" } as Section;
    const own = { ...piece("take", 96, 48, 10), gainDb: -4, fadeIn: 24, fadeOut: 12, sceneId: "kitchen" };
    const edited = { ...film, sections: [...film.sections.slice(0, 2), section], signs: [{ id: "s", at: 100, frames: 10, template: "title", text: {} }], mix: { ...film.mix, tracks: [...film.mix.tracks.slice(0, 1), track("takes", "dialogue", [own]), ...film.mix.tracks.slice(2)] } };
    const next = replaceFile(edited, "c", "fixed", asset());
    expect(next).toEqual({ ...edited, sections: [...film.sections.slice(0, 2), { ...section, assetId: "fixed" }], mix: { ...edited.mix, tracks: [edited.mix.tracks[0], { ...edited.mix.tracks[1], clips: [{ ...own, assetId: "fixed" }] }, edited.mix.tracks[2]] } });
    // One that has to be silent leaves the sound that he hears as it is.
    expect(replaceFile(edited, "c", "quiet", asset({ silentOnly: true })).mix).toEqual(edited.mix);
    expect(replaceFile(edited, "gone", "fixed", asset())).toBe(edited);
    expect(replaceFile(edited, "c", "picture", asset({ media: "image" }))).toBe(edited);
  });

  it("shows another version of a still with its camera move, and of one half without the sound of the other", () => {
    const pan = { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.5, y: 0.25, w: 0.5, h: 0.5 }, offset: 6, frames: 90 };
    const section = { ...still("a", 60), move: pan, focus: { x: 0.1, y: 0.1 }, sceneId: "porch" } as Section;
    expect(replaceFile(cut([section]), "a", "fixed", asset({ media: "image" })).sections).toEqual([{ ...section, assetId: "fixed" }]);
    const halves = split(film, 120);
    const [first = "", second = ""] = halves.sections.slice(2).map(({ id }) => id);
    const sounds = (edit: Edit) => edit.mix.tracks[1]?.clips.map(({ assetId, at: place, in: start, frames }) => [assetId, place, start, frames]);
    expect(sounds(replaceFile(halves, second, "fixed", asset()))).toEqual([["take", 96, 10, 24], ["fixed", 120, 34, 24]]);
    expect(sounds(replaceFile(halves, first, "fixed", asset()))).toEqual([["fixed", 96, 10, 24], ["take", 120, 34, 24]]);
  });

  it("splits a still that moves without changing its pace, however often", () => {
    const [from, to] = [{ x: 0, y: 0, w: 1, h: 1 }, { x: 0.5, y: 0.25, w: 0.5, h: 0.5 }];
    const pan = cut([{ ...still("a", 60), move: { from, to } } as Section]);
    const picture = { id: "picture", kind: "asset", projectId: null, rev: 1, deleted: false, updatedAt: "", updatedBy: { type: "system", name: "ALM" }, data: asset({ media: "image" }) } as Entity;
    const boxes = (edit: Edit) =>
      filmFromCut(asCut(edit), [picture]).segments.flatMap((each) => (each.picture.type === "still" ? Array.from({ length: each.frames }, (_, frame) => boxAt(each.picture as StillPicture, frame)) : []));
    const parts = split(split(pan, 20), 45);
    expect(lengths(parts).map(([, frames]) => frames)).toEqual([20, 25, 15]);
    expect(boxes(parts)).toEqual(boxes(pan));
    // A piece that starts later goes on from there.
    const later = trim(parts, String(parts.sections[1]?.id), "head", 5);
    expect(boxes(later)).toEqual([...boxes(pan).slice(0, 20), ...boxes(pan).slice(25)]);
  });

  it("brings the sound of a video that is put in, and none of a silent one", () => {
    const video = clip("new", "speech", 0, 30);
    expect(at(insertFile(film, 1, video, asset()), "takes")).toEqual([[48, 0, 30], [126, 10, 48]]);
    expect(at(insertFile(film, 1, video, asset({ silentOnly: true })), "takes")).toEqual([[126, 10, 48]]);
    const mute = insertFile(cut([still("a", 48)]), 1, video, asset());
    expect(mute.mix.tracks).toMatchObject([{ role: "dialogue", clips: [piece("speech", 48, 30)] }]);
  });

  it("swaps one half of a split shot and leaves the other half's sound alone", () => {
    const halves = split(film, 116);
    const second = halves.sections[3]?.id ?? "";
    const next = swap(halves, second, "other", asset({ frames: 100 }), FPS);
    expect(next.sections[3]).toMatchObject({ assetId: "other", in: 30, frames: 28 });
    expect(next.mix.tracks[1]?.clips).toEqual([piece("take", 96, 20, 10), piece("other", 116, 28, 30)]);
    const first = swap(halves, "c", "quiet", asset({ silentOnly: true }), FPS);
    expect(first.mix.tracks[1]?.clips).toEqual([piece("take", 116, 28, 30)]);
  });
});

describe("a film that came in finished", () => {
  // A long film brought in whole: 46 finished sections, and one recording each for
  // everything that is said, everything else, and the score, all as long as the film.
  const lengths46 = Array.from({ length: 46 }, (_, index) => 48 + ((index * 17) % 50));
  const starts = lengths46.map((_, index) => lengths46.slice(0, index).reduce((sum, frames) => sum + frames, 0));
  const all = lengths46.reduce((sum, frames) => sum + frames, 0);
  const stem = (id: string, role: Mix["tracks"][number]["role"]) => track(id, role, [piece(`${id}.flac`, 0, all)]);
  const windowCut = cut(lengths46.map((frames, index) => clip(`s${index}`, `${index}.mp4`, 0, frames)), [stem("dialogue", "dialogue"), stem("effects", "effects"), stem("score", "music")]);
  /** Which frame of a recording is heard on a frame of the film. */
  const heard = (edit: Edit, id: string, frame: number) => {
    const found = edit.mix.tracks.find((each) => each.id === id)?.clips.find((each) => frame >= each.at && frame < each.at + each.frames);
    return found && found.in + frame - found.at;
  };
  /** What is said and heard with a shot is what always was. */
  const inSync = (edit: Edit, id: string, at: number) => {
    const index = Number(id.slice(1));
    const shot = edit.sections.find((section) => section.id === id);
    const start = edit.sections.slice(0, edit.sections.findIndex((section) => section.id === id)).reduce((sum, { frames }) => sum + frames, 0);
    const wanted = (starts[index] ?? 0) + (shot?.type === "clip" ? shot.in : 0) + at;
    return [heard(edit, "dialogue", start + at), heard(edit, "effects", start + at)].every((frame) => frame === wanted);
  };
  const isWhole = (edit: Edit) => edit.sections.every(({ id, frames }) => inSync(edit, id, 0) && inSync(edit, id, frames - 1));

  it("keeps everybody's words when the first shot goes, or gets shorter", () => {
    expect(isWhole(windowCut)).toBe(true);
    const without = remove(windowCut, "s0");
    expect(lengthOf(without)).toBe(all - 48);
    expect(isWhole(without)).toBe(true);
    expect(isWhole(trim(windowCut, "s0", "head", 20))).toBe(true);
    expect(isWhole(trim(windowCut, "s0", "tail", 20))).toBe(true);
  });

  it("keeps lips in step through any number of edits", () => {
    let edit = windowCut;
    edit = move(edit, "s12", 3);
    edit = trim(edit, "s3", "head", 9);
    edit = remove(edit, "s20");
    edit = trim(edit, "s12", "tail", 11);
    expect(isWhole(edit)).toBe(true);
    expect(edit.mix.tracks.find(({ id }) => id === "score")?.clips).toHaveLength(1);
  });
});

describe("the mix", () => {
  const scored = addScore(addScore(film, "one", { name: "Simmer.wav", rights: "temp" }), "two", { name: "Boil", rights: "cleared" });

  it("switches scores and never adds one twice", () => {
    expect(scored.mix.scores.map(({ name }) => name)).toEqual(["Simmer", "Boil"]);
    expect(scored.mix.activeScoreId).toBe(scored.mix.scores[1]?.id);
    expect(addScore(scored, "one", { name: "Simmer.wav", rights: "temp" }).mix).toMatchObject({ scores: scored.mix.scores, activeScoreId: scored.mix.scores[0]?.id });
    expect("activeScoreId" in chooseScore(scored, null).mix).toBe(false);
  });

  it("stops the music until the line after it is over", () => {
    const next = addStop(scored, 50, FPS);
    expect(next.mix.stops).toEqual([{ at: 50, frames: 46 }]);
    expect(setStops(next, [{ at: 0, frames: 60 }, { at: 50, frames: 20 }]).mix.stops).toEqual([{ at: 0, frames: 70 }]);
    // The silence stays with its shot when the film around it changes.
    expect(trim(next, "a", "tail", 12).mix.stops).toEqual([{ at: 38, frames: 46 }]);
    const entity: Entity[] = [{ id: "one", kind: "asset", projectId: null, rev: 1, data: asset({ media: "audio" }), deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" } }];
    expect(filmFromCut(asCut(next), entity)).toMatchObject({ stops: [{ at: 50, frames: 46 }] });
  });

  it("gives the score a level of its own", () => {
    expect(setLevel(scored, "music", -6).mix.tracks.at(-1)).toMatchObject({ id: "score", gainDb: -6 });
    expect(setLevel(scored, "dialogue", 3).mix.tracks.map(({ gainDb }) => gainDb)).toEqual([3, 3, 0]);
  });
});

const by = { deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" }, rev: 1 } as const;
const asCut = (edit: Edit): Cut => ({
  id: "cut", kind: "cut", projectId: "p", ...by,
  data: { name: "Cut 01", number: 1, status: "draft", ...edit, sections: [...edit.sections], format: { width: 1920, height: 1080, fps: FPS }, basis: {} },
});

describe("making a cut", () => {
  const scene = { title: "Kitchen", status: "open", action: "", sound: "" } as const;
  const beat = { action: "", alternates: [], gapFrames: 0 };
  const entities: Entity[] = [
    { id: "p", kind: "project", projectId: null, ...by, data: { type: "commercial", title: "T", stage: "board", workspace: "studio", fps: FPS, aspect: "16:9", archived: false } },
    { id: "s1", kind: "scene", projectId: "p", ...by, data: { ...scene, order: "a0", frameAssetId: "picture" } },
    { id: "s2", kind: "scene", projectId: "p", ...by, data: { ...scene, order: "a1" } },
    { id: "b1", kind: "beat", projectId: "p", ...by, data: { ...beat, sceneId: "s1", order: "a0", speaker: "NONNA", line: "It is not ready.", advance: { type: "auto" }, voiceAssetId: "v1" } },
    { id: "b2", kind: "beat", projectId: "p", ...by, data: { ...beat, sceneId: "s1", order: "a1", speaker: "On screen", line: "Eleven minutes later", advance: { type: "frames", frames: 48 } } },
    { id: "b3", kind: "beat", projectId: "p", ...by, data: { ...beat, sceneId: "s2", order: "a0", line: "", gapFrames: 12, advance: { type: "frames", frames: 300 } } },
    { id: "shot", kind: "shot", projectId: "p", ...by, data: { sceneId: "s2", order: "a0", beatIds: ["b3"], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48, pickedTakeId: "t1" } },
    { id: "t1", kind: "take", projectId: "p", ...by, data: { shotId: "shot", number: 1, assetId: "take", status: "picked", recipe: { provider: "", model: "", prompt: "", params: {}, referenceAssetIds: [] } } },
    { id: "picture", kind: "asset", projectId: null, ...by, data: asset({ media: "image", mime: "image/png" }) },
    { id: "take", kind: "asset", projectId: null, ...by, data: asset() },
    { id: "v1", kind: "asset", projectId: null, ...by, data: asset({ media: "audio", durationMs: 1000 }) },
  ];
  const live = buildFilm(entities);
  const data = freeze({ film: live, number: 3, mix: undefined, basis: { s1: 4, s2: 1 } });
  const made: Cut = { ...asCut(film), data };
  const played = filmFromCut(made, entities);

  it("is the same film, frame for frame and sound for sound", () => {
    expect(data).toMatchObject({ name: "Cut 03", number: 3, status: "draft", basis: { s1: 4, s2: 1 } });
    expect(played.frames).toBe(live.frames);
    expect(played.scenes.map(({ id, at: from, frames }) => [id, from, frames])).toEqual(live.scenes.map(({ id, at: from, frames }) => [id, from, frames]));
    const videos = (each: typeof live) => each.segments.filter(({ picture }) => picture.type === "video").map(({ at: from, frames, picture }) => [from, frames, picture]);
    expect(videos(played)).toEqual(videos(live));
    const heard = (each: typeof live) => each.sounds.map(({ assetId, at: from, frames, in: start }) => [assetId, from, frames, start]);
    expect(heard(played)).toEqual(heard(live));
  });

  it("keeps a sign where it was, and moves it with its shot", () => {
    const strip = ({ at: from, frames, text }: { at: number; frames: number; text: object }) => ({ at: from, frames, text });
    expect(played.overlays.map(strip)).toEqual(live.overlays.map(strip));
    const [first] = data.sections;
    const later = trim(data, first?.id ?? "", "head", 10);
    expect(later.signs?.[0]?.at).toBe((data.signs?.[0]?.at ?? 0) - 10);
    expect(remove(data, first?.id ?? "").signs).toEqual([]);
  });

  it("puts every line on the strip", () => {
    expect(cutRoomFilm(made, entities).beats).toMatchObject([{ at: 0, frames: 24, gap: 0, sceneId: "s1" }]);
  });

  it("keeps a shared sound clip unsplit when a fade crosses the replacement boundary", () => {
    const splitFilm: Edit = {
      sections: [
        { id: "first", type: "clip", assetId: "take", in: 0, frames: 12, fit: "cover", muted: false },
        { id: "second", type: "clip", assetId: "take", in: 12, frames: 36, fit: "cover", muted: false },
      ],
      mix: {
        ...film.mix,
        tracks: [{ id: "t1", role: "dialogue", name: "Dialogue", gainDb: 0, muted: false, solo: false, clips: [{ assetId: "take", at: 0, in: 0, frames: 48, gainDb: 0, fadeIn: 24, fadeOut: 0 }] }],
        stops: [],
      },
      signs: [],
    };
    const next = replaceFile(splitFilm, "second", "fx-take", { media: "video", silentOnly: false });
    expect(next.sections[1]).toMatchObject({ id: "second", assetId: "fx-take", fit: "cover", muted: false });
    expect(next.mix.tracks[0]?.clips).toEqual(splitFilm.mix.tracks[0]?.clips);
  });
});

describe("cutting on the beat", () => {
  const every = (seconds: number) => ({ beatsSec: Array.from({ length: 40 }, (_, n) => n * seconds) });
  const long = () => asset({ frames: 1000 });
  const starts = (edit: Edit) => edit.sections.reduce<number[]>((all, { frames }) => [...all, (all.at(-1) ?? 0) + frames], [0]);

  it("moves the picture alone, and the film stays as long as it was", () => {
    const next = cutOnBeats(film, every(0.55), FPS, long);
    // Beats are at 1.65 and 2.2 seconds, then 3.85 and 4.4.
    expect(starts(next)).toEqual([0, 53, 92, 144]);
    expect(next.mix).toBe(film.mix);
    // The take goes on from the same moment, so its lips are where its sound is.
    expect(next.sections[2]).toMatchObject({ in: 6, frames: 52 });
    expect(movedCuts(film, next)).toBe(2);
    expect(cutOnBeats(next, every(0.55), FPS, long).sections).toEqual(next.sections);
  });

  it("shows nothing that isn't in the file, and makes nothing too short to see", () => {
    const tight = cut([still("a", 48), clip("c", "take", 2, 48)]);
    expect(rollRange(tight, "c", FPS, long)).toEqual([-2, 42]);
    // The beat is five frames before the cut, and the take has only two more.
    expect(cutOnBeats(tight, { beatsSec: [43 / FPS] }, FPS, long)).toBe(tight);
    const short = cut([still("a", 48), still("b", 8), still("c", 48)]);
    expect(starts(cutOnBeats(short, { beatsSec: [52 / FPS] }, FPS, long))).toEqual([0, 48, 56, 104]);
    expect(roll(film, "a", 5)).toBe(film);
  });

  it("knows how much faster the music has to play to end with the film", () => {
    expect(tempoForEnd(film, every(0.61), FPS)).toBeCloseTo(6.1 / 6, 6);
    expect(tempoForEnd(film, { beatsSec: [1, 2] }, FPS)).toBeUndefined();
  });

  it("puts a sound in from a frame on, never past the end", () => {
    const next = addEffect(film, "slam", 130, 48);
    expect(at(next, "bed")).toEqual([[0, 0, 144], [130, 0, 14]]);
    expect(addEffect(film, "slam", 144, 10)).toBe(film);
    expect(addEffect(cut([still("a", 48)]), "slam", 0, 10).mix.tracks).toMatchObject([{ role: "effects", clips: [{ assetId: "slam", frames: 10 }] }]);
  });
});
