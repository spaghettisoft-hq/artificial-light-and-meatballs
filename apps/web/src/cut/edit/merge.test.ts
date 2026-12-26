// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Mix, Section } from "../../protocol";
import { mergeCut, tieLine } from "../../store";
import { dress, slotsOf, type Style, stylesOf } from "../cards/styles";
import { chooseScore, dropScore, setDuck, setLevel, setStops } from "./mix";
import { insert, move, remove, setWords, split, swap, trim, trimToLength } from "./moves";
import { type Edit, lengthOf, shotAt, shotsOf, type SoundPiece } from "./shots";

const clip = (id: string, assetId: string, start: number, frames: number): Section => ({ id, type: "clip", assetId, in: start, frames, fit: "cover", muted: true });
const card = (id: string, text: Record<string, string>, over: object = {}): Section => ({ id, type: "card", template: "title", text, frames: 48, ...over });
const piece = (assetId: string, at: number, frames: number, start = 0): SoundPiece => ({ assetId, at, in: start, frames, gainDb: 0, fadeIn: 0, fadeOut: 0 });
const track = (id: string, role: Mix["tracks"][number]["role"], clips: SoundPiece[]) => ({ id, role, name: id, clips, gainDb: 0, muted: false, solo: false });
const END: Style = { id: "end", name: "End card", template: "end", look: {} };
const video = { sha256: "a", name: "take.mp4", mime: "video/mp4", bytes: 1, media: "video" as const, frames: 900, fps: 24, rights: "cleared" as const, origin: "upload" as const, silentOnly: false, workspace: "studio" as const, tags: [], derived: {} };

const film: Edit = {
  sections: [clip("a", "take-a", 10, 48), clip("b", "take-b", 0, 48), card("c", { title: "Al Dente", subtitle: "Say it" }), clip("d", "take-d", 5, 48)],
  mix: {
    tracks: [track("voices", "voice", [piece("line-b", 60, 20), piece("line-d", 150, 30)]), track("takes", "dialogue", [piece("take-a", 0, 48, 10), piece("take-d", 144, 48, 5)]), track("bed", "effects", [piece("bed", 0, 192)])],
    scores: [{ id: "s1", name: "Boil", assetId: "boil", rights: "cleared" }, { id: "s2", name: "Simmer", assetId: "simmer", rights: "cleared" }],
    activeScoreId: "s1",
    duckDb: -12,
    targetLufs: -14,
  },
  signs: [{ id: "sign", at: 100, frames: 20, template: "lower-third", text: { name: "Nonna" } }],
  captions: [{ id: "cap-b", at: 60, frames: 20, text: "It is not ready." }, { id: "cap-d", at: 150, frames: 30, text: "Now it is." }],
};
const merged = (mine: Edit, theirs: Edit, was = film) => mergeCut(was, mine, theirs).cut;
const at = (edit: Edit, id: string) => edit.mix.tracks.find((each) => each.id === id)?.clips.map((each) => [each.assetId, each.at, each.in, each.frames]);
const sectionOf = (edit: Edit, id: string) => edit.sections.find((each) => each.id === id);
const write = (edit: Edit, id: string, text: string): Edit => ({ ...edit, captions: (edit.captions ?? []).map((each) => (each.id === id ? { ...each, text } : each)) });

/** Spans that go on where the one before ends, as one. */
const joinedSpans = (spans: readonly (readonly number[])[]): number[][] =>
  spans.reduce<number[][]>((all, [from = 0, to = 0]) => {
    const last = all.at(-1);
    if (last?.[1] === from) last[1] = to;
    else all.push([from, to]);
    return all;
  }, []);

describe("two people at one cut", () => {
  it("keeps a trim and a title, and the sound follows the shots", () => {
    const result = merged(trim(film, "a", "tail", 20), setWords(film, "c", "title", "Theirs"));
    expect(result).toEqual(setWords(trim(film, "a", "tail", 20), "c", "title", "Theirs"));
  });

  it("adds up two changes that both moved everything after them", () => {
    const added = card("new", { title: "Hi" });
    const result = merged(insert(film, 0, added), trim(film, "b", "tail", 10));
    expect(result).toEqual(trim(insert(film, 0, added), "b", "tail", 10));
    expect(at(result, "takes")).toEqual([["take-a", 48, 10, 48], ["take-d", 182, 5, 48]]);
    expect(result.captions?.map((each) => each.at)).toEqual([108, 188]);
  });

  it("merges a card line by line, and its background and logo by themselves", () => {
    const own = (edit: Edit, over: object): Edit => ({ ...edit, sections: edit.sections.map((each) => (each.id === "c" ? ({ ...each, ...over } as Section) : each)) });
    const result = merged(own(setWords(film, "c", "title", "Mine"), { background: "#111111" }), own(setWords(film, "c", "subtitle", "Theirs"), { logoAssetId: "logo" }));
    expect(sectionOf(result, "c")).toMatchObject({ text: { title: "Mine", subtitle: "Theirs" }, background: "#111111", logoAssetId: "logo" });
  });

  it("keeps words in lines that the card's style shows", () => {
    const styled = (edit: Edit): Edit => ({ ...edit, sections: edit.sections.map((each) => (each.id === "c" ? card("c", { title: "Al Dente", tagline: "Say it", ink: "#FFFFFF" }, { template: "end", logoAssetId: "logo" }) : each)) });
    const mine = mergeCut(film, setWords(film, "c", "subtitle", "Say it once"), styled(film));
    expect(sectionOf(mine.cut, "c")).toEqual(card("c", { title: "Al Dente", subtitle: "Say it once" }));
    expect(tieLine(mine.ties)).toBe("Your version of this shot replaced one from another device. Undo brings it back.");
    const theirs = mergeCut(film, styled(film), setWords(film, "c", "subtitle", "Sing it"));
    expect(sectionOf(theirs.cut, "c")).toEqual(sectionOf(styled(film), "c"));
    expect(tieLine(theirs.ties)).toContain("“Sing it”");
    expect(merged(trim(film, "a", "tail", 8), styled(film))).toEqual(trim(styled(film), "a", "tail", 8));
  });

  it("takes all of a sign from me when one of us chose another style for it", () => {
    const sign = (over: object): Edit => ({ ...film, signs: (film.signs ?? []).map((each) => ({ ...each, ...over })) });
    const [mine, styled] = [sign({ text: { name: "Nonna Rosa" } }), sign({ template: "title", text: { title: "Nonna" } })];
    const kept = mergeCut(film, mine, styled);
    expect(kept.cut.signs).toEqual(mine.signs);
    expect(tieLine(kept.ties)).toContain("Undo brings it back.");
    expect(merged(styled, mine).signs).toEqual(styled.signs);
    // Moving it is no reason to give up their style.
    expect(merged(sign({ at: 110 }), styled).signs).toEqual([{ ...styled.signs?.[0], at: 110 }]);
  });

  it("counts a line that is gone as a change", () => {
    const cleared = { ...film, sections: film.sections.map((each) => (each.id === "c" ? card("c", { title: "Al Dente" }) : each)) };
    for (const result of [merged(cleared, setWords(film, "c", "title", "New")), merged(setWords(film, "c", "title", "New"), cleared)]) {
      expect(sectionOf(result, "c")).toMatchObject({ text: { title: "New" } });
      expect(sectionOf(result, "c")).not.toHaveProperty("text.subtitle");
    }
  });

  it("lets mine win a tie, and says so only then", () => {
    const { cut, ties } = mergeCut(film, setWords(film, "c", "title", "Say it"), setWords(film, "c", "title", "Sing it"));
    expect(sectionOf(cut, "c")).toMatchObject({ text: { title: "Say it" } });
    expect(tieLine(ties)).toBe("Your “Say it” replaced “Sing it”, which was just written somewhere else. Undo brings it back.");
    expect(tieLine(mergeCut(film, setWords(film, "c", "title", "Same"), setWords(film, "c", "title", "Same")).ties)).toBeUndefined();
    expect(tieLine(mergeCut(film, trimToLength(film, "a", "tail", 20), trimToLength(film, "a", "tail", 30)).ties)).toBeUndefined();
    expect(tieLine(mergeCut(film, write(film, "cap-b", "Mine."), write(film, "cap-b", "Theirs.")).ties)).toContain("“Theirs.”");
    expect(tieLine(mergeCut(film, remove(film, "c"), setWords(film, "c", "title", "Sing it")).ties)).toContain("You took out “Sing it”");
  });

  it("keeps a shot out that they took out, unless I changed it or wrote on it", () => {
    const without = remove(film, "b");
    expect(merged(trim(film, "a", "tail", 8), without).sections.map(({ id }) => id)).toEqual(["a", "c", "d"]);
    for (const mine of [trim(film, "b", "tail", 8), write(film, "cap-b", "Almost.")]) {
      const result = merged(mine, without);
      expect(result).toEqual(mine);
    }
    expect(merged(without, trim(film, "b", "tail", 8)).sections.map(({ id }) => id)).toEqual(["a", "c", "d"]);
  });

  it("keeps my last shot, with its sound, when each of us took out the other's", () => {
    const two = remove(remove(film, "c"), "b");
    const [mine, theirs] = [remove(two, "a"), remove(two, "d")];
    expect(merged(mine, theirs, two)).toEqual(mine);
    expect(merged(mine, merged(mine, theirs, two), two)).toEqual(mine);
  });

  it("puts their new shot after the neighbor it had", () => {
    const [one, two] = [card("one", { title: "1" }), card("two", { title: "2" })];
    expect(merged(insert(film, 1, one), insert(film, 3, two)).sections.map(({ id }) => id)).toEqual(["a", "one", "b", "c", "two", "d"]);
    expect(merged(move(film, "d", 0), insert(film, 2, two)).sections.map(({ id }) => id)).toEqual(["d", "a", "b", "two", "c"]);
  });

  it("keeps the trim of a half that was just split off", () => {
    const halves = split(film, 24);
    const second = halves.sections[1]?.id ?? "";
    const mine = trim(halves, second, "tail", 10);
    const result = merged(mine, setWords(film, "c", "title", "Theirs"));
    expect(result.sections.map(({ frames }) => frames)).toEqual([24, 14, 48, 48, 48]);
    expect(at(result, "takes")).toEqual(at(mine, "takes"));
  });

  it("follows a split into the second half", () => {
    const halves = split(film, 48 + 6);
    const moved = { ...film, captions: film.captions?.map((each) => (each.id === "cap-b" ? { ...each, at: 70 } : each)) };
    // The caption lies in the second half. My split didn't move it, and they did.
    expect(merged(halves, moved).captions?.[0]?.at).toBe(70);
    expect(merged(halves, { ...film, captions: film.captions?.slice(1) }).captions).toHaveLength(1);
    const louder = { ...film, mix: { ...film.mix, tracks: [...film.mix.tracks, track("knock", "effects", [piece("knock", 48, 40)])] } };
    expect(at(merged(halves, louder), "knock")).toEqual([["knock", 48, 0, 40]]);
  });

  it("puts one end from me and the other from them on one shot, with its sound and its caption", () => {
    const moved = { ...film, captions: film.captions?.map((each) => (each.id === "cap-d" ? { ...each, at: 160 } : each)) };
    const result = merged(trim(film, "d", "head", 6), trim(moved, "d", "tail", 10));
    expect(sectionOf(result, "d")).toMatchObject({ in: 11, frames: 32 });
    expect(at(result, "takes")?.[1]).toEqual(["take-d", 144, 11, 32]);
    expect(result.captions?.[1]).toMatchObject({ at: 154 });
  });

  describe("when somebody split a shot that both changed", () => {
    /** Which frames of the file play, piece by piece. */
    const plays = (edit: Edit) => edit.sections.flatMap((each) => (each.type === "clip" && each.assetId === "take-a" ? [[each.in, each.in + each.frames]] : []));
    const second = (edit: Edit) => edit.sections[1]?.id ?? "";
    const splitAt = (frame: number) => split(film, frame);

    it.each([
      ["split at different places", splitAt(10), splitAt(20), [[10, 20], [20, 58]]],
      ["split at the same place", splitAt(14), splitAt(14), [[10, 24], [24, 58]]],
      ["split, and I had trimmed the end", trim(film, "a", "tail", 20), splitAt(20), [[10, 38]]],
      ["split, and I had trimmed the start", trim(film, "a", "head", 20), splitAt(10), [[30, 58]]],
      ["split, and I had taken it out", remove(film, "a"), splitAt(20), []],
      ["taken out, and I had split it", splitAt(20), remove(film, "a"), [[10, 30], [30, 58]]],
      ["trimmed, and I had split it", splitAt(20), trim(film, "a", "head", 6), [[10, 30], [30, 58]]],
      ["left alone, and I had split it", splitAt(20), setWords(film, "c", "title", "Theirs"), [[10, 30], [30, 58]]],
    ])("takes my pieces when it was %s", (_name, mine, theirs, expected) => {
      const result = merged(mine, theirs);
      expect(plays(result)).toEqual(expected);
      expect(at(result, "takes")?.filter(([asset]) => asset === "take-a").map(([, , start, frames]) => [start, Number(start) + Number(frames)])).toEqual(joinedSpans(expected));
      expect(merged(mine, result)).toEqual(result);
    });

    it("keeps the sound under my pieces of a card, whatever they did to its start", () => {
      const mine = split(film, 96 + 20);
      for (const theirs of [trim(film, "c", "head", 6), move(split(film, 96 + 30), "c", 0)]) {
        const heard = (edit: Edit) => [...framesOf(edit)].filter(([picture]) => picture.startsWith("c")).map(([, sound]) => sound);
        expect(heard(merged(mine, theirs))).toEqual(heard(mine));
      }
      const swapped = move(mine, mine.sections[3]?.id ?? "", 0);
      expect(framesOf(merged(swapped, setWords(film, "c", "title", "Theirs")))).toEqual(framesOf(swapped));
    });

    it("puts their caption on the half of a card that shows its frame", () => {
      const mine = split(film, 96 + 20);
      const theirs = { ...film, captions: [...(film.captions ?? []), { id: "new", at: 96 + 30, frames: 6, text: "New" }] };
      const moved = move(mine, mine.sections[3]?.id ?? "", 0);
      expect(merged(moved, theirs).captions?.find(({ id }) => id === "new")).toMatchObject({ at: 10 });
    });

    it("comes out the same again when my pieces ended up the other way round", () => {
      const halves = split(film, 96 + 20);
      const mine = move(halves, halves.sections[3]?.id ?? "", 4);
      const result = merged(mine, remove(move(film, "d", 0), "c"));
      expect(merged(mine, result)).toEqual(result);
      expect(mergeCut(film, mine, result).ties).toEqual([]);
    });

    it("leaves my pieces where I put them", () => {
      const halves = splitAt(20);
      const mine = move(halves, second(halves), 3);
      const result = merged(mine, trim(film, "a", "head", 6));
      expect(result.sections.map(({ id }) => id)).toEqual(mine.sections.map(({ id }) => id));
      expect(plays(result)).toEqual([[10, 30], [30, 58]]);
      expect(at(result, "takes")).toEqual(at(mine, "takes"));
    });

    it("takes their pieces when only they changed the shot", () => {
      const theirs = trim(splitAt(20), "a", "tail", 5);
      expect(plays(merged(trim(film, "d", "tail", 5), theirs))).toEqual([[10, 25], [30, 58]]);
    });

    it("keeps what they put on a piece of theirs while its frame still plays", () => {
      const theirs = splitAt(30);
      const on = { ...theirs, captions: [{ id: "late", at: 40, frames: 6, text: "Late" }, { id: "early", at: 5, frames: 6, text: "Early" }, ...(theirs.captions ?? [])] };
      const captions = (edit: Edit) => edit.captions?.map(({ id, at: from }) => [id, from]).slice(0, 2);
      expect(captions(merged(splitAt(20), on))).toEqual([["early", 5], ["late", 40]]);
      expect(captions(merged(trim(film, "a", "tail", 20), on))).toEqual([["early", 5], ["cap-b", 40]]);
    });

    it("says so, and names their words when there were any", () => {
      expect(tieLine(mergeCut(film, splitAt(10), splitAt(20)).ties)).toBe("Your version of this shot replaced one from another device. Undo brings it back.");
      expect(tieLine(mergeCut(film, split(film, 110), setWords(film, "c", "title", "Theirs")).ties)).toContain("“Theirs”");
    });

    it("knows the same file added twice from two halves of a shot", () => {
      const again = insert(film, 1, clip("again", "take-a", 0, 58));
      expect(plays(merged(again, trim(film, "a", "tail", 8)))).toEqual([[10, 50], [0, 58]]);
    });
  });

  it.each([
    ["a new take", (edit: Edit) => swap(edit, "a", "other", video, 24), (edit: Edit) => trimToLength(edit, "a", "tail", 30), "a"],
    ["a picture over a card", (edit: Edit) => swap(edit, "c", "other", video, 24), (edit: Edit) => setWords(edit, "c", "title", "Written"), "c"],
  ])("takes my whole shot when one of us made it %s and the other changed it too", (_name, other, small, id) => {
    for (const [mine, theirs] of [[other(film), small(film)], [small(film), other(film)]] as const) {
      const result = merged(mine, theirs);
      expect(sectionOf(result, id)).toEqual(sectionOf(mine, id));
      expect(at(result, "takes")).toEqual(at(mine, "takes"));
      expect(merged(mine, result)).toEqual(result);
    }
    expect(sectionOf(merged(setWords(film, "c", "subtitle", "Mine"), other(film)), id)).toEqual(sectionOf(id === "a" ? other(film) : setWords(film, "c", "subtitle", "Mine"), id));
  });

  it("merges the mix by fader, score and silence", () => {
    const result = merged(setStops(setLevel(film, "music", -6), [{ at: 60, frames: 12 }]), setDuck(setStops(trim(film, "a", "tail", 20), [{ at: 150, frames: 12 }]), -20));
    expect(result.mix.duckDb).toBe(-20);
    expect(result.mix.tracks.at(-1)).toMatchObject({ id: "score", gainDb: -6 });
    expect(result.mix.stops).toEqual([{ at: 40, frames: 12 }, { at: 150, frames: 12 }]);
    expect(merged(chooseScore(film, "s2"), dropScore(film, "s2")).mix).toMatchObject({ activeScoreId: "s2", scores: [{ id: "s1" }, { id: "s2" }] });
  });

  it("keeps the sound of a cut that has no shots", () => {
    const plain = { ...film, sections: [], signs: [], captions: [] };
    expect(merged(setDuck(plain, -3), setLevel(plain, "effects", -9), plain).mix.tracks.at(-1)).toMatchObject({ gainDb: -9, clips: [piece("bed", 0, 192)] });
  });
});

/** Numbers that are the same on every run. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % sides;
  };
}

/** Like the film that came in finished: 46 shots, and one recording of the dialogue under all of them. */
function finished(): Edit {
  const sections = Array.from({ length: 46 }, (_, index): Section => (index % 5 === 4 ? card(`s${index}`, { title: `Title ${index}` }) : clip(`s${index}`, `take-${index}`, index * 3, 40 + ((index * 7) % 50))));
  const start = (index: number) => sections.slice(0, index).reduce((sum, { frames }) => sum + frames, 0);
  const end = start(46);
  const spots = [1, 6, 12, 18, 23, 31, 40];
  return {
    sections,
    mix: {
      tracks: [track("dialogue", "dialogue", [piece("dialogue", 0, end)]), track("effects", "effects", [piece("effects", 0, end)]), track("voices", "voice", spots.map((index) => piece(`line-${index}`, start(index) + 12, 30)))],
      scores: [], duckDb: -12, targetLufs: -14,
    },
    captions: spots.map((index) => ({ id: `cap-${index}`, at: start(index) + 12, frames: 20, text: `Line ${index}` })),
    signs: [],
  };
}

/** What a hand could do to one of these shots. Each is a shot of its own, so nobody touches the other's. */
function edited(film: Edit, roll: (sides: number) => number, mayTouch: (index: number) => boolean, canMove: boolean): Edit {
  let edit = film;
  const own = film.sections.filter((_, index) => mayTouch(index)).map(({ id }) => id);
  for (let step = 0; step < 1 + roll(6); step++) {
    const id = own[roll(own.length)] ?? "";
    const shot = shotsOf(edit).find(({ section }) => section.id === id);
    if (!shot) continue;
    const { section, was } = shot;
    const kind = roll(9);
    // Nothing is trimmed to less than a quarter of a second.
    const most = Math.min(20, was.frames - 5);
    if (kind < 2 && most < 1) continue;
    if (kind === 0) edit = trim(edit, id, "tail", roll(most));
    // A card's sound has no picture to tell where it was, so only its end is trimmed here.
    else if (kind === 1 && section.type === "clip") edit = trim(edit, id, "head", roll(most));
    else if (kind === 2 && was.frames > 12) {
      const before = new Set(edit.sections.map((each) => each.id));
      edit = split(edit, was.at + 6 + roll(was.frames - 12));
      own.push(...edit.sections.flatMap((each) => (before.has(each.id) ? [] : [each.id])));
    } else if (kind === 3) edit = remove(edit, id);
    else if (kind === 4) edit = setWords(edit, id, "title", `Words ${roll(1000)}`);
    else if (kind === 5 && section.type === "card") edit = setWords(edit, id, slotsOf(section.template)[1] ?? "title", `More ${roll(1000)}`);
    // Another take, or another style for a card.
    else if (kind === 7 && section.type === "clip") edit = swap(edit, id, `alt-${id}`, { ...video, frames: 200 }, 24);
    else if (kind === 8 && section.type === "card") {
      const style = stylesOf(undefined)[roll(2)] ?? END;
      edit = { ...edit, sections: edit.sections.map((each) => (each.id === id && each.type === "card" ? dress(each, roll(2) ? style : END) : each)) };
    } else if (kind === 6 && canMove) edit = move(edit, id, roll(edit.sections.length));
  }
  return edit;
}

/** Everything written on cards. */
const wordsOf = (edit: Edit): string[] => edit.sections.flatMap((section) => (section.type === "card" ? Object.values(section.text) : []));

describe("taking an edit back after somebody went on", () => {
  it("never takes words away that they wrote since, also on a card that came back", () => {
    for (let seed = 1; seed <= 600; seed++) {
      const roll = dice(seed);
      const all = () => true;
      const mine = edited(film, roll, all, true);
      // They take back what I did first, as undo on their device does, or go on from it.
      const theirs = edited(roll(2) ? film : mine, roll, all, true);
      const { cut } = mergeCut(mine, theirs, film, "mine");
      const written = wordsOf(theirs).filter((words) => !wordsOf(mine).includes(words) && !wordsOf(film).includes(words));
      expect(wordsOf(cut), `seed ${seed}`).toEqual(expect.arrayContaining(written));
      // With nobody else there, all of it is taken back.
      expect(mergeCut(mine, mine, film, "mine").cut, `seed ${seed}`).toEqual(film);
    }
  });
});

/** Whether a section makes sense by itself: its frames are in its file, and its style shows its words. */
function isWhole(section: Section, files: ReadonlyMap<string, number>): boolean {
  if (section.type === "card") return Object.keys(section.text).every((slot) => slotsOf(section.template).includes(slot) || slot.startsWith("spare-"));
  return section.type !== "clip" || (section.in >= 0 && section.in + section.frames <= (files.get(section.assetId) ?? 200));
}

/** For every frame of every shot: which frame of which picture it shows, and what is heard with it. */
function framesOf(edit: Edit): Map<string, string> {
  const heard = edit.mix.tracks.filter(({ role }) => role !== "voice").flatMap(({ clips }) => clips);
  const frames = new Map<string, string>();
  for (const { section, was } of shotsOf(edit)) {
    const near = heard.filter((each) => each.at < was.at + was.frames && was.at < each.at + each.frames).sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : a.in - a.at - (b.in - b.at)));
    for (let frame = 0; frame < was.frames; frame++) {
      const picture = section.type === "clip" ? `${section.assetId}@${section.in + frame}` : `${section.id}@${frame}`;
      const now = was.at + frame;
      let sound = "";
      for (const each of near) if (each.at <= now && now < each.at + each.frames) sound += `${each.assetId}@${each.in + now - each.at},`;
      frames.set(picture, sound);
    }
  }
  return frames;
}

const pictureAt = (edit: Edit, frame: number): string => {
  const shot = shotAt(edit, frame);
  if (!shot) return "";
  const { section, was } = shot;
  return section.type === "clip" ? `${section.assetId}@${section.in + frame - was.at}` : `${section.id}+${frame - was.at}`;
};

describe("any two sets of edits", () => {
  const film = finished();
  const rolls = Array.from({ length: 300 }, (_, seed) => {
    const roll = dice(seed + 1);
    const isMine = (index: number) => index % 2 === 0;
    const [mine, theirs] = [edited(film, roll, isMine, true), edited(film, roll, (index) => !isMine(index), false)];
    return { seed, isMine, mine, theirs, result: mergeCut(film, mine, theirs) };
  });

  it("keep everything that only one side did, and no tie is seen", () => {
    for (const { seed, isMine, mine, theirs, result } of rolls) {
      const old = new Map(film.sections.map(({ id }, index) => [id, index]));
      for (const [index, { id }] of film.sections.entries()) expect(sectionOf(result.cut, id), `${seed}: ${id}`).toEqual(sectionOf(isMine(index) ? mine : theirs, id));
      const added = [...mine.sections, ...theirs.sections].filter(({ id }) => !old.has(id));
      for (const each of added) expect(sectionOf(result.cut, each.id), `${seed}: new`).toEqual(each);
      expect(result.cut.sections).toHaveLength(new Set(result.cut.sections.map(({ id }) => id)).size);
      const order = (edit: Edit) => edit.sections.map(({ id }) => id).filter((id) => sectionOf(mine, id) && sectionOf(result.cut, id));
      expect(order(result.cut), `${seed}: order`).toEqual(order(mine));
      expect(result.ties, `${seed}`).toEqual([]);
    }
  });

  it("leave every sound on the same frame of its picture", () => {
    for (const { seed, mine, theirs, result } of rolls) {
      const [now, own, other] = [result.cut, mine, theirs].map(framesOf) as [Map<string, string>, Map<string, string>, Map<string, string>];
      // One look for all of its frames. There are thousands, and asking about each by itself takes seconds.
      expect([...now].filter(([picture, heard]) => heard !== (own.get(picture) ?? other.get(picture))), `${seed}`).toEqual([]);
    }
  });

  it("leave every line and caption in its shot, where it was", () => {
    const thingsOf = (edit: Edit) => new Map([
      ...(edit.mix.tracks.find(({ role }) => role === "voice")?.clips ?? []).map((each) => [each.assetId, pictureAt(edit, each.at)] as const),
      ...(edit.captions ?? []).map((each) => [each.id, pictureAt(edit, each.at)] as const),
    ]);
    const before = thingsOf(film);
    for (const { seed, mine, theirs, result } of rolls) {
      const [now, own, other] = [result.cut, mine, theirs].map(thingsOf) as [Map<string, string>, Map<string, string>, Map<string, string>];
      for (const [id, place] of before) {
        const expected = !own.has(id) || !other.has(id) ? undefined : own.get(id) === place ? other.get(id) : own.get(id);
        expect(now.get(id), `${seed}: ${id}`).toBe(expected);
      }
    }
  });

  it("come out the same when they are merged again", () => {
    for (const { seed, mine, result } of rolls) expect(mergeCut(film, mine, result.cut).cut, `${seed}`).toEqual(result.cut);
  });

  it("never play a frame twice, and never bring back what I took out", () => {
    const small = { ...film, sections: film.sections.slice(0, 6), captions: [], mix: { ...film.mix, tracks: [track("dialogue", "dialogue", [piece("dialogue", 0, lengthOf({ sections: film.sections.slice(0, 6) }))])] } };
    const count = (edit: Edit) => {
      const counts = new Map<string, number>();
      for (const section of edit.sections) if (section.type === "clip") for (let frame = 0; frame < section.frames; frame++) counts.set(`${section.assetId}@${section.in + frame}`, (counts.get(`${section.assetId}@${section.in + frame}`) ?? 0) + 1);
      return counts;
    };
    const before = count(small);
    const files = new Map(small.sections.flatMap((each) => (each.type === "clip" ? [[each.assetId, each.in + each.frames] as const] : [])));
    for (let seed = 1; seed <= 400; seed++) {
      const roll = dice(seed * 31);
      const [mine, theirs] = [edited(small, roll, () => true, true), edited(small, roll, () => true, true)];
      const { cut } = mergeCut(small, mine, theirs);
      for (const section of cut.sections) expect(isWhole(section, files), `${seed}: ${JSON.stringify(section)}`).toBe(true);
      const [now, own, other] = [cut, mine, theirs].map(count) as [Map<string, number>, Map<string, number>, Map<string, number>];
      for (const [frame, times] of now) {
        expect(times, `${seed}: ${frame}`).toBeLessThanOrEqual(Math.max(own.get(frame) ?? 0, other.get(frame) ?? 0));
        if (before.has(frame)) expect(own.has(frame), `${seed}: ${frame} is back`).toBe(true);
      }
      const [heard, ownHeard, otherHeard] = [cut, mine, theirs].map(framesOf) as [Map<string, string>, Map<string, string>, Map<string, string>];
      expect([...heard].filter(([picture, sound]) => sound !== (ownHeard.get(picture) ?? otherHeard.get(picture))), `${seed}`).toEqual([]);
      expect(mergeCut(small, mine, cut).cut, `${seed}: again`).toEqual(cut);
    }
  });

  it("let mine win wherever both touched the same", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const roll = dice(seed * 77);
      const [mine, theirs] = [edited(film, roll, () => true, true), edited(film, roll, () => true, true)];
      const { cut } = mergeCut(film, mine, theirs);
      expect(mergeCut(film, mine, cut).cut, `${seed}: again`).toEqual(cut);
      for (const was of film.sections) {
        const [own, now] = [sectionOf(mine, was.id), sectionOf(cut, was.id)];
        if (!own) expect(now, `${seed}: ${was.id} is out`).toBeUndefined();
        const ends = (section: Section | undefined) => (section?.type === "clip" ? { start: section.in, end: section.in + section.frames } : { length: section?.frames });
        for (const [end, frame] of Object.entries(ends(own))) if (own && (ends(was) as Record<string, number>)[end] !== frame) expect(ends(now), `${seed}: ${was.id} ${end}`).toHaveProperty(end, frame);
        for (const [field, value] of Object.entries(own ?? {})) {
          if (!["text", "in", "frames"].includes(field) && JSON.stringify(value) !== JSON.stringify((was as Record<string, unknown>)[field])) expect(now, `${seed}: ${was.id} ${field}`).toHaveProperty(field, value);
        }
      }
      const end = lengthOf(cut);
      for (const each of [...(cut.captions ?? []), ...cut.mix.tracks.flatMap(({ clips }) => clips)]) expect(each.at >= 0 && each.at < end && each.frames > 0, `${seed}: inside`).toBe(true);
      for (const each of cut.captions ?? []) expect(each.at + each.frames).toBeLessThanOrEqual(end);
    }
  });
});
