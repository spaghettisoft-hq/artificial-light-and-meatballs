// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Entity } from "../../film";
import type { Section } from "../../protocol";
import type { Peaks } from "../../player";
import { trim } from "../edit/moves";
import type { Edit } from "../edit/shots";
import { captionAt, captionsFromScript, isGuess, reword } from "./captions";
import { readable } from "./reading";

const by = { deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" }, rev: 1, projectId: "p" } as const;
const beat = (id: string, line: string, voiceAssetId?: string): Entity => ({
  id, kind: "beat", ...by, data: { sceneId: "s", order: "a0", line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...(voiceAssetId && { voiceAssetId }) },
});
const still = (id: string, frames: number): Section => ({ id, type: "still", assetId: "x", frames });
const piece = (assetId: string, at: number, frames: number) => ({ assetId, at, in: 0, frames, gainDb: 0, fadeIn: 0, fadeOut: 0 });
const edit: Edit = {
  sections: [still("a", 100), still("b", 200)],
  mix: { tracks: [{ id: "voices", role: "voice", name: "", clips: [piece("v1", 10, 12), piece("v2", 120, 60)], gainDb: 0, muted: false, solo: false }], scores: [], duckDb: 0, targetLufs: -14 },
};
const entities: Entity[] = [
  beat("b1", "Now.", "v1"),
  beat("b2", "I set a timer. I am not a wizard."),
  { id: "j", kind: "job", ...by, data: { type: "voice", input: { text: "I set a timer. I am not a wizard." }, status: "succeeded", result: { assetId: "v2" }, attempt: 1 } },
];

describe("captions", () => {
  it("come from the script, at the moment each line is heard, for as long as they take to read", () => {
    const captions = captionsFromScript(edit, entities, 24);
    expect(captions.map(({ at, text }) => [at, text])).toEqual([[10, "Now."], [120, "I set a timer. I am not a wizard."]]);
    expect(captions[0]?.frames).toBe(29);
    expect(captions[1]?.frames).toBe(60);
  });

  it("say what was recorded, also when the script says something else now", () => {
    const made = (id: string, type: "voice" | "generate", input: Record<string, unknown>, assetId: string): Entity => ({ id, kind: "job", ...by, data: { type, input, status: "succeeded", result: { assetId }, attempt: 1 } });
    const said = (...recorded: Entity[]) => captionsFromScript(edit, [beat("b1", "Rewritten.", "v1"), ...recorded], 24).map(({ text }) => text);
    expect(said(made("j", "voice", { text: "The first words." }, "v1"))).toEqual(["The first words."]);
    expect(said(made("j", "generate", { beatId: "b1", line: "The paid words." }, "v1"))).toEqual(["The paid words."]);
    const shot: Entity = { id: "s1", kind: "shot", ...by, data: { sceneId: "s", order: "a0", beatIds: ["b1"], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 } };
    const take = (...lines: { beatId: string; text: string }[][]): Entity => ({
      id: "t1", kind: "take", ...by, data: { shotId: "s1", number: 1, assetId: "v2", status: "ready", recipe: { provider: "p", model: "m", prompt: "", params: {}, referenceAssetIds: [], ...(lines[0] && { lines: lines[0] }) } },
    });
    expect(said(shot, take([{ beatId: "b1", text: "I said “not yet” yesterday" }, { beatId: "gone", text: "When?" }]))).toEqual(["Rewritten.", "I said “not yet” yesterday When?"]);
    // Nobody in the picture was asked to say anything.
    expect(said(shot, take([]))).toEqual(["Rewritten."]);
    // It is from before this was written down, so the script is all there is to go by, and he is told.
    expect(said(shot, take())).toEqual(["Rewritten.", "Rewritten."]);
    const isToldWith = (made: Entity) => isGuess({ ...edit, mix: { ...edit.mix, tracks: edit.mix.tracks.map((track) => ({ ...track, clips: track.clips.slice(1) })) } }, [beat("b1", "Rewritten."), shot, made]);
    expect([isToldWith(take()), isToldWith(take([]))]).toEqual([true, false]);
  });

  describe("of a recording that was cut", () => {
    const line = "One two three four five six seven eight.";
    const words = [beat("b1", line, "v1"), { id: "v1", kind: "asset", ...by, data: { name: "", media: "audio", durationMs: 10_000, derived: {} } } as unknown as Entity];
    const cut = (...pieces: [at: number, from: number, frames: number][]): Edit => ({
      ...edit,
      mix: { ...edit.mix, tracks: [{ id: "takes", role: "dialogue", name: "", clips: pieces.map(([at, from, frames]) => ({ ...piece("v1", at, frames), in: from })), gainDb: 0, muted: false, solo: false }] },
    });
    const said = (pieces: Edit, wave?: Peaks) => captionsFromScript(pieces, words, 24, () => wave).map(({ text }) => text);
    /** Loud from second 4 to 6, with a little noise all the way. */
    const wave: Peaks = { perSecond: 10, values: Uint8Array.from({ length: 100 }, (_, index) => (index >= 40 && index < 60 ? 200 : 8)) };

    it("have only the words that are heard, and none twice", () => {
      expect(said(cut([0, 0, 240]))).toEqual([line]);
      expect(said(cut([0, 0, 120], [150, 120, 120]))).toEqual(["One two three four", "five six seven eight."]);
      expect(said(cut([0, 0, 60]))).toEqual(["One two"]);
    });

    it("end with the recording, and not with the picture that is held after it", () => {
      // The file is 240 frames long. The film waits another 240 on its last picture.
      expect(captionsFromScript(cut([0, 0, 480]), words, 24)).toMatchObject([{ at: 0, frames: 240, text: line }]);
      expect(captionsFromScript(cut([0, 120, 360]), words, 24)).toMatchObject([{ at: 0, frames: 120, text: "five six seven eight." }]);
    });

    it("end with the film, though the recording goes on", () => {
      // The film is 300 frames long, and the last half of this is never heard.
      expect(captionsFromScript(cut([180, 0, 240]), words, 24)).toMatchObject([{ at: 180, frames: 120, text: "One two three four" }]);
      expect(captionsFromScript(cut([300, 0, 240]), words, 24)).toEqual([]);
    });

    it("know where somebody speaks in it", () => {
      expect(said(cut([0, 84, 72]), wave)).toEqual([line]);
      expect(captionsFromScript(cut([0, 84, 72]), words, 24, () => wave)[0]).toMatchObject({ at: 12 });
      expect(said(cut([0, 0, 90]), wave)).toEqual([]);
      expect(said(cut([0, 0, 120], [150, 120, 120]), wave)).toEqual(["One two three four", "five six seven eight."]);
    });
  });

  describe("of a film that came in", () => {
    const scene = (id: string, lines: string[]): Entity[] =>
      lines.map((line, index): Entity => ({ id: `${id}${index}`, kind: "beat", ...by, data: { sceneId: id, order: `a${index}`, line, speaker: line === "MONDAY" ? "On screen" : "Gail", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } }));
    const file = (id: string, origin = "import") => ({ id, kind: "asset", ...by, data: { name: "", media: "video", origin, derived: {} } }) as unknown as Entity;
    const script = [...scene("two", ["Now it is."]), ...scene("one", ["It is not ready.", "MONDAY", "When?"]), ...["film", "stem", "mix", "score"].map((id) => file(id)), file("read", "scratch"), file("his", "upload")];
    const clip = (id: string, sceneId: string, start: number, muted = true): Section => ({ id, type: "clip", assetId: "film", sceneId, in: start, frames: 100, fit: "contain", muted });
    const track = (assetId: string, role: "dialogue" | "effects" | "music") => ({ id: assetId, role, name: "", clips: [piece(assetId, 0, 300)], gainDb: 0, muted: false, solo: false });
    const film = (tracks: Edit["mix"]["tracks"], muted = true): Edit => ({ sections: [clip("1", "one", 0, muted), clip("2", "one", 100, muted), clip("3", "two", 200, muted)], mix: { ...edit.mix, tracks } });
    const said = (cut: Edit) => captionsFromScript(cut, script, 24).map(({ at, text }) => [at, text]);
    const all = [[0, "It is not ready."], [152, "When?"], [200, "Now it is."]];

    it("say what the script has in each scene, wherever the dialogue is", () => {
      expect(said(film([], false))).toEqual(all);
      expect(said(film([track("stem", "dialogue"), track("mix", "effects")]))).toEqual(all);
      expect(said(film([track("mix", "effects"), track("score", "music")]))).toEqual(all);
      expect(said(film([track("read", "dialogue")]))).toEqual(all);
      // Nobody knows what is said in a file that he put in himself.
      expect(said(film([track("his", "dialogue"), track("score", "music")]))).toEqual([]);
      expect(isGuess(film([], false), script)).toBe(true);
    });

    it("come when somebody speaks, and not for a scene that is out or silent", () => {
      const cut = film([track("stem", "dialogue")]);
      const speaks = (index: number) => (index >= 50 && index < 80) || (index >= 120 && index < 150);
      const wave = { perSecond: 24, values: Uint8Array.from({ length: 300 }, (_, index) => (speaks(index) ? 200 : 3)) };
      const captions = captionsFromScript(cut, script, 24, () => wave);
      expect(captions.map(({ at, text }) => [at, text])).toEqual([[50, "It is not ready."], [135, "When?"]]);
      expect(said({ ...cut, sections: cut.sections.slice(2) })).toEqual([[0, "Now it is."]]);
    });

    it("leave the same words in another scene alone", () => {
      const twice = [...scene("one", ["Thank you."]), ...scene("two", ["Thank you."]), file("stem")];
      const voice = { ...track("v9", "dialogue"), role: "voice" as const, clips: [piece("v9", 210, 50)] };
      for (const beatId of ["two0", undefined]) {
        const made: Entity = { id: "j9", kind: "job", ...by, data: { type: "voice", input: { text: "Thank you.", ...(beatId && { beatId }) }, status: "succeeded", result: { assetId: "v9" }, attempt: 1 } };
        expect(captionsFromScript(film([track("stem", "dialogue"), voice]), [...twice, made], 24).map(({ at }) => at)).toEqual([0, 210]);
      }
    });

    it("leave a line that he had recorded again to its new voice", () => {
      const voice = { ...track("v9", "dialogue"), role: "voice" as const, clips: [piece("v9", 210, 50)] };
      const made: Entity = { id: "j9", kind: "job", ...by, data: { type: "generate", input: { beatId: "two0", line: "Now it is, love." }, status: "succeeded", result: { assetId: "v9" }, attempt: 1 } };
      expect(captionsFromScript(film([track("stem", "dialogue"), voice]), [...script, made], 24).map(({ at, text }) => [at, text])).toEqual([...all.slice(0, 2), [210, "Now it is, love."]]);
    });
  });

  it("follow the cut when it changes", () => {
    const captioned = { ...edit, captions: captionsFromScript(edit, entities, 24) };
    expect(trim(captioned, "a", "tail", 40).captions?.map(({ at }) => at)).toEqual([10, 80]);
  });

  it("make way for the next one, and never outlast the film", () => {
    const tight = [{ id: "1", at: 0, frames: 5, text: "One" }, { id: "2", at: 12, frames: 5, text: "Two" }];
    expect(readable(tight, 24, 30).map(({ frames }) => frames)).toEqual([12, 18]);
  });

  it("leave the time of all the others alone, such as those that came in with a film", () => {
    const captions = [{ id: "1", at: 0, frames: 4, text: "A long line that nobody could read in four frames." }, { id: "2", at: 50, frames: 4, text: "Two" }];
    expect(reword({ ...edit, captions }, "2", "Three", 24).captions).toEqual([captions[0], { id: "2", at: 50, frames: 29, text: "Three" }]);
  });

  it("stay up longer when there is more to read", () => {
    const captioned = { ...edit, captions: [{ id: "1", at: 0, frames: 29, text: "Now." }] };
    const longer = reword(captioned, "1", "Now, before anybody at that door gets any other ideas.", 24);
    expect(longer.captions?.[0]?.frames).toBe(77);
    expect(captionAt(longer.captions ?? [], 76)?.id).toBe("1");
    expect(captionAt(longer.captions ?? [], 77)).toBeUndefined();
  });
});
