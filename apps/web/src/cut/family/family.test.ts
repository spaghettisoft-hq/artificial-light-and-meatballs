// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Mix, Section } from "../../protocol";
import { setLevel } from "../edit/mix";
import { insert, move, remove, trim } from "../edit/moves";
import { mergeCut } from "../../store";
import { type Cut, type Edit, lengthOf } from "../edit/shots";
import { newsFrom } from "./child";
import { editionsOf, familyOf, headingOf, isSameKind, labelOf, nextName, shapeOf, sizeOf, sourceFor, versionName } from "./names";
import { propose } from "./proposal";
import { blocksOf, bringBack, filling, only, renew, without } from "./scenes";
import { withNews } from "./take-news";
import { variantsFor } from "./Versions";

const still = (id: string, sceneId: string, frames: number): Section => ({ id, type: "still", assetId: id, sceneId, frames });
const piece = (assetId: string, at: number, frames: number) => ({ assetId, at, in: 0, frames, gainDb: 0, fadeIn: 0, fadeOut: 0 });
const mix: Mix = {
  tracks: [{ id: "voices", role: "voice", name: "Voices", clips: [piece("v1", 10, 30), piece("v2", 60, 30), piece("v3", 160, 30)], gainDb: 0, muted: false, solo: false }],
  scores: [], duckDb: -12, targetLufs: -14, stops: [{ at: 60, frames: 20 }],
};
/** Three scenes of 48, 96 and 72 frames. The second has two shots. */
const parent: Edit = {
  sections: [still("a", "one", 48), still("b", "two", 48), still("c", "two", 48), still("d", "three", 72)],
  mix,
  captions: [{ id: "k1", at: 10, frames: 30, text: "One" }, { id: "k2", at: 60, frames: 30, text: "Two" }],
};

describe("a shorter film", () => {
  it("knows how long each scene is and how much of it is spoken", () => {
    expect(blocksOf(parent)).toEqual([{ id: "one", frames: 48, spoken: 30 }, { id: "two", frames: 96, spoken: 30 }, { id: "three", frames: 72, spoken: 30 }]);
  });

  it("keeps the opening and the end, and as much of what is said as fits", () => {
    const blocks = [["open", 240, 100], ["talk", 240, 200], ["view", 240, 0], ["joke", 240, 200], ["end", 120, 40]].map(([id, frames, spoken]) => ({ id: String(id), frames: Number(frames), spoken: Number(spoken) }));
    expect([...propose(blocks, 840)].sort()).toEqual(["end", "joke", "open", "talk"]);
    expect([...propose(blocks, 600)].sort()).toEqual(["end", "joke", "open"]);
    expect([...propose(blocks, 10_000)]).toHaveLength(5);
    expect(propose(blocks, 100).size).toBe(1);
  });

  it("drops a scene and brings it back exactly", () => {
    const shorter = without(parent, "two");
    expect(lengthOf(shorter)).toBe(120);
    expect(shorter.mix.tracks[0]?.clips.map(({ assetId, at }) => [assetId, at])).toEqual([["v1", 10], ["v3", 64]]);
    expect(shorter.captions).toHaveLength(1);
    expect(bringBack(shorter, parent, "two")).toEqual(parent);
    const end = only(parent, new Set(["three"]));
    expect(bringBack(bringBack(end, parent, "two"), parent, "one")).toEqual(parent);
  });

  it("leaves music that runs under the film where it is, and brings back what began in the scene", () => {
    const music = { id: "music", role: "music" as const, name: "Music", clips: [piece("bed", 0, 216)], gainDb: 0, muted: false, solo: false };
    const scored: Edit = { ...parent, mix: { ...mix, tracks: [...mix.tracks, music] } };
    for (const id of ["one", "two", "three"]) expect(bringBack(without(scored, id), scored, id), id).toEqual(scored);
    expect(renew(scored, trim(scored, "b", "tail", 24), "two").mix.tracks[1]?.clips).toHaveLength(1);
    const newer = { ...film(), rev: 2, data: { ...film().data, mix: { ...scored.mix, tracks: [mix.tracks[0] as Mix["tracks"][number], { ...music, clips: [piece("bed", 0, 100)] }] } } };
    expect(newsFrom(scored, newer, cut("v", "V", 2, "film", { versionOf: "film" }))?.changed).toEqual(["one"]);
  });

  it("puts new music in the place of the old, however much of it changed", () => {
    const music = (clips: ReturnType<typeof piece>[]) => ({ id: "music", role: "music" as const, name: "Music", clips, gainDb: 0, muted: false, solo: false });
    const scored = (clips: ReturnType<typeof piece>[]): Edit => ({ ...parent, mix: { ...mix, tracks: [...mix.tracks, music(clips)] } });
    const before = scored([piece("bed", 0, 216)]);
    const beds = (edit: Edit) => edit.mix.tracks[1]?.clips.map(({ assetId, at, in: start, frames }) => [assetId, at, start, frames]);
    for (const next of [piece("bed", 0, 100), { ...piece("bed", 0, 216), in: 24 }, piece("other", 0, 216)]) {
      expect(beds(renew(before, scored([next]), "one"))).toEqual([[next.assetId, 0, next.in, next.frames]]);
      // The same when he had left the scene out in the meantime.
      if (next.assetId === "bed") expect(beds(bringBack(without(before, "one"), scored([next]), "one"))).toEqual([["bed", 0, next.in, next.frames]]);
    }
    expect(beds(renew(before, scored([]), "one"))).toEqual([]);
    // The same music may begin in another scene too, and that one stays.
    const twice = scored([piece("bed", 0, 40), piece("bed", 150, 40)]);
    for (const id of ["one", "two", "three"]) {
      expect(bringBack(without(twice, id), twice, id), id).toEqual(twice);
      expect(renew(twice, twice, id), id).toEqual(twice);
    }
  });

  it("keeps the whole time of a caption that runs into the next scene", () => {
    const long: Edit = { ...parent, captions: [{ id: "k1", at: 36, frames: 30, text: "One" }, { id: "k2", at: 130, frames: 40, text: "Two" }] };
    for (const id of ["one", "two", "three"]) expect(renew(long, long, id), id).toEqual(long);
    expect(bringBack(without(long, "two"), long, "two")).toEqual(long);
    // It never outlasts the film.
    expect(renew(long, trim(long, "d", "tail", 60), "three").captions?.at(-1)).toMatchObject({ at: 130, frames: 26 });
  });

  it("takes a newer scene from the parent and keeps how it was framed", () => {
    const focus = { x: 0.2, y: 0.5 };
    const child: Edit = { ...parent, sections: parent.sections.map((section) => (section.id === "b" ? ({ ...section, focus } as Section) : section)) };
    const newer: Edit = { ...parent, sections: parent.sections.with(1, { ...still("b", "two", 24) }) };
    const next = renew(child, newer, "two");
    expect(next.sections.map(({ frames }) => frames)).toEqual([48, 24, 48, 72]);
    expect(next.sections[1]).toMatchObject({ focus });
  });
});

describe("music whose scene is left out", () => {
  const music = (...clips: ReturnType<typeof piece>[]) => ({ id: "music", role: "music" as const, name: "Music", clips, gainDb: 0, muted: false, solo: false });
  const scored = (...clips: ReturnType<typeof piece>[]): Edit => ({ ...parent, mix: { ...mix, tracks: [...mix.tracks, music(...clips)] } });
  const before = scored(piece("bed", 0, 216));
  const beds = (edit: Edit) => edit.mix.tracks.find(({ id }) => id === "music")?.clips.map(({ assetId, at, frames, sceneId }) => [assetId, at, frames, ...(sceneId ? [sceneId] : [])]);
  const newest = (edit: Edit): Cut => ({ ...film(), rev: 2, data: { ...film().data, ...edit, sections: [...edit.sections] } });
  const version = (edit: Edit) => cut("v", "V", 2, "film", { versionOf: "film", targetFrames: 1440, ...edit, sections: [...edit.sections] });

  it("remembers the scene it began in, and forgets it when that is back", () => {
    const shorter = without(before, "one");
    expect(beds(shorter)).toEqual([["bed", 0, 216, "one"]]);
    expect(beds(without(shorter, "two"))).toEqual([["bed", 0, 216, "one"]]);
    expect(bringBack(shorter, before, "one")).toEqual(before);
    expect(bringBack(bringBack(without(shorter, "two"), before, "one"), before, "two")).toEqual(before);
    // It begins with the first scene after its own that is there.
    expect(beds(bringBack(without(shorter, "two"), before, "two"))).toEqual([["bed", 0, 216, "one"]]);
    // Its scene is still there when only one shot of it goes.
    expect(beds(remove(scored(piece("bed", 48, 100)), "b"))).toEqual([["bed", 48, 100]]);
  });

  it("goes when its scene comes back with other music", () => {
    const shorter = without(before, "one");
    expect(beds(bringBack(shorter, scored(piece("other", 0, 216)), "one"))).toEqual([["other", 0, 216]]);
    expect(beds(bringBack(shorter, scored(), "one"))).toEqual([]);
  });

  it("stays when the scene that it lies under is renewed", () => {
    for (const id of ["two", "three"]) {
      const last = only(before, new Set([id]));
      expect(beds(renew(last, before, id)), id).toEqual([["bed", 0, 216, "one"]]);
    }
    expect(renew(without(before, "one"), before, "two")).toEqual(without(before, "one"));
  });

  it("is news when the film has other music there, and is replaced without its scene", () => {
    const shorter = version(without(before, "one"));
    expect(newsFrom(before, newest(trim(before, "a", "tail", 24)), shorter)).toBeNull();
    for (const [clips, left] of [[[piece("other", 0, 100)], [["other", 0, 100, "one"]]], [[], []]] as const) {
      const news = newsFrom(before, newest(scored(...clips)), shorter);
      expect(news).toMatchObject({ changed: [], added: [], removed: [], music: ["one"] });
      const next = news && withNews(shorter.data, news, false);
      expect(next && beds(next)).toEqual(left);
      expect(next?.sections).toEqual(shorter.data.sections);
      expect(next && newsFrom(before, newest(scored(...clips)), version(next))).toBeNull();
    }
  });

  it("goes from a version that was made before music remembered its scene", () => {
    const { mix: marked, ...rest } = without(before, "one");
    const old: Edit = { ...rest, mix: { ...marked, tracks: marked.tracks.map((track) => ({ ...track, clips: track.clips.map(({ sceneId: _, ...clip }) => clip) })) } };
    for (const [clips, left] of [[[piece("other", 0, 100)], [["other", 0, 100, "one"]]], [[], []]] as const) {
      const news = newsFrom(before, newest(scored(...clips)), version(old));
      expect(news).toMatchObject({ music: ["one"] });
      expect(news && beds(withNews(old, news, false))).toEqual(left);
    }
  });

  it("is news when the film has it on another track, such as one that is off", () => {
    const off: Mix["tracks"][number] = { id: "spare", role: "music", name: "Spare", clips: [], gainDb: 0, muted: true, solo: false };
    const on = (isOff: boolean): Edit => ({ ...parent, mix: { ...mix, tracks: [...mix.tracks, music(...(isOff ? [] : [piece("bed", 0, 216)])), { ...off, clips: isOff ? [piece("bed", 0, 216)] : [] }] } });
    const clipsOn = (edit: Edit, id: string) => edit.mix.tracks.find((track) => track.id === id)?.clips.length;
    const shorter = without(on(false), "one");
    const news = newsFrom(on(false), newest(on(true)), version(shorter));
    expect(news).toMatchObject({ changed: [], music: ["one"] });
    const next = news && withNews(shorter, news, false);
    expect(next && [clipsOn(next, "music"), clipsOn(next, "spare")]).toEqual([0, 1]);
    // The same in a version that has the scene.
    expect(newsFrom(on(false), newest(on(true)), version(on(false)))).toMatchObject({ changed: ["one"], music: [] });
  });

  it("stays where it begins inside a shot", () => {
    // The shot under it got ten frames more at its start, so the music begins ten frames in.
    const film = trim(without(before, "one"), "b", "head", -10);
    expect(beds(film)).toEqual([["bed", 10, 216, "one"]]);
    const other: Mix["tracks"][number] = { ...music(), clips: [{ ...piece("other", 10, 100), sceneId: "one" }] };
    const now: Edit = { ...film, mix: { ...film.mix, tracks: film.mix.tracks.map((track) => (track.id === "music" ? other : track)) } };
    const news = newsFrom(film, newest(now), version(film));
    expect(news).toMatchObject({ music: ["one"], changed: [] });
    expect(news && withNews(film, news, false)).toEqual(now);
    // The same when a scene after it comes back.
    expect(beds(bringBack(without(film, "three"), before, "three"))).toEqual([["bed", 10, 216, "one"]]);
  });

  it("is still known after somebody else changed the cut meanwhile", () => {
    const { cut: merged } = mergeCut(before, without(before, "one"), trim(before, "b", "tail", 24));
    expect(beds({ ...merged })).toEqual([["bed", 0, 216, "one"]]);
    expect(bringBack(merged, before, "one")).toEqual(trim(before, "b", "tail", 24));
  });

  it("follows the film when that leaves the scene out too, and changes the music after it", () => {
    const now = without(scored(piece("other", 0, 100)), "one");
    const whole = version(before);
    const news = newsFrom(before, newest(now), whole);
    expect(news).toMatchObject({ changed: [], removed: ["one"] });
    expect(news && withNews(whole.data, news, false)).toEqual(now);
  });
});

const cut = (id: string, name: string, number: number, parentId?: string, over: Partial<Cut["data"]> = {}): Cut => ({
  id, kind: "cut", projectId: "p", rev: 1, deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" },
  data: { name, number, status: "draft", ...parent, sections: [...parent.sections], format: { width: 1920, height: 1080, fps: 24 }, basis: {}, ...(parentId && { parentId }), ...over },
});

const film = () => cut("film", "Cut 01", 1);
const wide = { width: 1920, height: 1080, fps: 24 };
const upright = { width: 1080, height: 1920, fps: 24 };

describe("a family of cuts", () => {
  const film = cut("film", "The Window, from its 46 sections", 9, undefined, { status: "approved" });
  const tall = cut("tall", "The one for Instagram", 10, "film", { format: upright, versionOf: "film", status: "approved" });
  const sixty = cut("sixty", "Cut 09, 60 seconds", 11, "film", { targetFrames: 1440, versionOf: "film" });
  const both = cut("both", "Cut 09, 60 seconds, 9:16", 12, "sixty", { targetFrames: 1440, format: upright, versionOf: "film" });
  const next = cut("next", "Cut 13", 13, "film");
  const tallNext = cut("tallNext", nextName(tall, 14), 14, "tall", { format: upright, versionOf: "film" });
  const other = cut("other", "Cut 15, 9:16", 15);
  const cuts = [other, tallNext, next, both, sixty, tall, film];
  const ids = (list: readonly Cut[]) => list.map(({ id }) => id);

  it("shows the newest of each, the film first, whatever they are called", () => {
    for (const each of [next, tall, tallNext, both]) expect(ids(familyOf(each, cuts))).toEqual(["next", "tallNext", "sixty", "both"]);
    // On an older edit of the film he stays on that one.
    expect(ids(familyOf(film, cuts))).toEqual(["film", "tallNext", "sixty", "both"]);
    expect(ids(editionsOf(tallNext, cuts))).toEqual(["film", "next"]);
    // A name alone makes no version.
    expect(ids(familyOf(other, cuts))).toEqual(["other"]);
    expect(familyOf(next, cuts).map((each) => labelOf(each, next))).toEqual(["16:9", "9:16", "60s", "60s 9:16"]);
    expect([isSameKind(tall, tallNext), isSameKind(tall, both), isSameKind(film, next), isSameKind(film, tall)]).toEqual([true, false, true, false]);
  });

  it("is about the cut he is on, and not about others that were made from the same one", () => {
    // A film brought in whole: the cut, its 46 sections and a music audition.
    const others = (letter: string) => ({ sections: parent.sections.map((section, index) => ({ ...section, id: `${letter}${index}` })) });
    const main = cut("main", "Cut 08", 8);
    const parts = cut("parts", "The Window, from its 46 sections", 9, "main", others("0"));
    const audition = cut("audition", "Music audition (temp)", 10, "main", others("a"));
    const all = [audition, parts, main];
    for (const each of all) {
      expect(ids(familyOf(each, all))).toEqual([each.id]);
      expect(ids(editionsOf(each, all))).toEqual([each.id]);
      expect(sourceFor(each, { shape: "9:16" }, all)?.id).toBe(each.id);
    }
  });

  it("suggests a name, and keeps the one that he gave", () => {
    expect(versionName(film, { format: upright, targetFrames: 720 })).toBe("The Window, from its 46 sections, 30 seconds, 9:16");
    expect(versionName(film, { format: wide, targetFrames: 720 })).toBe("The Window, from its 46 sections, 30 seconds");
    expect([nextName(film, 13), nextName(tall, 14), nextName(both, 16)]).toEqual(["Cut 13", "The one for Instagram", "Cut 16, 60 seconds, 9:16"]);
  });

  it("heads the room with the cut, and with a version's name only when he gave it one", () => {
    expect([film, sixty, both, tall, next, other].map((each) => headingOf(each, cuts))).toEqual(["The Window, from its 46 sections", "Cut 09", "Cut 09", "The one for Instagram", "Cut 13", "Cut 15, 9:16"]);
  });

  it("makes each kind from the best there is, and none twice", () => {
    expect(sourceFor(sixty, { seconds: 30 }, cuts)?.id).toBe("next");
    expect(sourceFor(tallNext, { shape: "1:1" }, cuts)?.id).toBe("next");
    expect(sourceFor(both, { shape: "1:1" }, cuts)?.id).toBe("sixty");
    expect(sourceFor(both, { seconds: 30 }, cuts)?.id).toBe("tallNext");
    expect(sourceFor(next, { shape: "9:16" }, cuts)).toBeUndefined();
    expect(sourceFor(tall, { seconds: 60 }, cuts)).toBeUndefined();
  });

  it("offers only what is new and shorter", () => {
    const minutes = (seconds: number) => ({ sections: [still("a", "one", seconds * 24)] });
    const long = cut("long", "Cut 01", 1, undefined, minutes(70));
    const titles = (each: Cut, all: readonly Cut[]) => variantsFor(each, all).map(({ title }) => title);
    expect(titles(long, [long])).toEqual(["Make a 9:16", "Make a 1:1", "Make a 60", "Make a 30", "Make a 15"]);
    const vertical = cut("v", "Vertical", 2, "long", { ...minutes(70), format: upright, versionOf: "long" });
    expect(titles(long, [vertical, long])).toEqual(["Make a 1:1", "Make a 60", "Make a 30", "Make a 15"]);
    expect(titles(vertical, [vertical, long])).toEqual(["Make a 1:1", "Make a 60", "Make a 30", "Make a 15"]);
    const short = cut("short", "Cut 02", 2, undefined, minutes(20));
    expect(titles(short, [short])).toEqual(["Make a 9:16", "Make a 1:1", "Make a 15"]);
  });

  it("keeps the short side of the film it is made from", () => {
    expect(sizeOf("9:16", { width: 3840, height: 2160 })).toEqual({ width: 2160, height: 3840 });
    expect(sizeOf("1:1", wide)).toEqual({ width: 1080, height: 1080 });
    expect(shapeOf(upright)).toBe("9:16");
  });
});

describe("news from the film", () => {
  const film = cut("film", "Cut 01", 1);
  const tall = cut("tall", "Cut 01, 9:16", 2, "film", { versionOf: "film" });
  const changed = (edit: Edit): Cut => ({ ...film, rev: 5, data: { ...film.data, ...edit, sections: [...edit.sections] } });

  it("names the scenes that changed, and nothing when nothing that matters did", () => {
    const newer = changed(trim(parent, "b", "tail", 24));
    expect(newsFrom(parent, newer, tall)).toMatchObject({ changed: ["two"], added: [], removed: [], hasNewMix: false });
    expect(newsFrom(parent, changed(parent), tall)).toBeNull();
    // Each version has its own framing.
    const framed = parent.sections.map((section) => ({ ...section, focus: { x: 0.1, y: 0.5 } }) as Section);
    expect(newsFrom(parent, changed({ ...parent, sections: framed }), tall)).toBeNull();
    // He made this one a moment after the edit, so it has it already.
    expect(newsFrom(parent, newer, { ...tall, data: { ...tall.data, ...trim(parent, "b", "tail", 24), sections: [...newer.data.sections] } })).toBeNull();
  });

  it("is only about the mix when only the mix changed", () => {
    // The first touch of the music fader adds a track with nothing on it.
    const newer = changed(setLevel(parent, "music", -6));
    expect(newsFrom(parent, newer, tall)).toMatchObject({ changed: [], added: [], removed: [], hasNewMix: true });
  });

  it("takes back a music level that the film took back", () => {
    const quiet = setLevel(parent, "music", -6);
    const version = { ...tall, data: { ...tall.data, ...quiet, sections: [...quiet.sections] } };
    const news = newsFrom(quiet, changed(parent), version);
    expect(news).toMatchObject({ changed: [], hasNewMix: true });
    expect(news && withNews(version.data, news, false).mix).toEqual(parent.mix);
  });

  it("follows the order of the scenes, and keeps what he added next to its scene", () => {
    const swapped = move(parent, "d", 1);
    const own = insert(tall.data, 4, still("e", "four", 24));
    const mine = { ...tall, data: { ...tall.data, ...own, sections: [...own.sections] } };
    const news = newsFrom(parent, changed(swapped), mine);
    expect(news).toMatchObject({ changed: [], added: [], removed: [], isReordered: true });
    const next = news && withNews(mine.data, news, false);
    expect(next?.sections.map(({ id }) => id)).toEqual(["a", "d", "e", "b", "c"]);
    expect(next?.captions?.map(({ id, at }) => [id, at])).toEqual([["k1", 10], ["k2", 156]]);
    // He has them in this order already, or only one of them.
    expect(newsFrom(parent, changed(swapped), { ...tall, data: { ...tall.data, ...swapped, sections: [...swapped.sections] } })).toBeNull();
    const one = without(parent, "three");
    expect(newsFrom(parent, changed(swapped), { ...tall, data: { ...tall.data, ...one, sections: [...one.sections] } })).toBeNull();
  });

  it("fills another shape with the scenes that it brings", () => {
    const imported = (edit: Edit): Edit => ({ ...edit, sections: edit.sections.map(({ id, sceneId = "", frames }) => ({ id, sceneId, frames, type: "clip", assetId: id, in: 0, fit: "contain", muted: true })) });
    const before = imported(parent);
    const newer = changed(trim(before, "b", "tail", 24));
    const upright = filling(before);
    const news = newsFrom(before, newer, { ...tall, data: { ...tall.data, ...upright, sections: [...upright.sections] } });
    expect(news).toMatchObject({ changed: ["two"] });
    const fits = (edit: Edit) => edit.sections.map((section) => section.type === "clip" && section.fit);
    expect(news && fits(withNews(upright, news, true))).toEqual(["cover", "cover", "cover", "cover"]);
    expect(news && fits(withNews(before, news, false))).toEqual(["contain", "contain", "contain", "contain"]);
  });

  it("tells a shorter one only about the scenes it has", () => {
    const short = { ...tall, data: { ...tall.data, ...without(parent, "two"), sections: [...without(parent, "two").sections], targetFrames: 720 } };
    const newer = changed(insert(trim(parent, "b", "tail", 24), 4, still("e", "four", 24)));
    expect(newsFrom(parent, newer, short)).toBeNull();
  });
});
