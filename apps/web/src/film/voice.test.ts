import { describe, expect, it } from "vitest";
import { VOICES } from "../cast/voices";
import type { DataOf, Entity } from "../protocol";
import { buildFilm, unsaidLines } from ".";
import { POOL } from "./casting";

const by = { type: "owner", name: "Director" } as const;
const entity = <K extends Entity["kind"]>(kind: K, id: string, data: DataOf<K>): Entity =>
  // The kind and its data are paired by the type parameter.
  ({ id, kind, projectId: "p", rev: 1, data, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: by }) as Entity;
const project = entity("project", "p", { type: "commercial", title: "", stage: "writing", workspace: "studio", fps: 24, aspect: "16:9", archived: false });
const scene = (status: DataOf<"scene">["status"] = "open") => entity("scene", "s", { order: "a0", title: "", status, action: "", sound: "" });
const beat = (id: string, line: string, speaker?: string) =>
  entity("beat", id, { sceneId: "s", order: `a${id}`, line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...(speaker && { speaker }) });
const sound = (id: string) =>
  entity("asset", id, { sha256: id, name: id, mime: "audio/wav", bytes: 1, media: "audio", durationMs: 1000, rights: "cleared", origin: "scratch", silentOnly: false, workspace: "studio", tags: [], derived: {} });
const said = (id: string, text: string, voiceId: string) =>
  entity("job", id, { type: "voice", input: { text, voice: { engine: "scratch", voiceId, speed: 1 } }, status: "succeeded", result: { assetId: `v${id}` }, attempt: 1 });

const voicesOf = (entities: Entity[]) => new Map(unsaidLines([project, scene(), ...entities]).map(({ beatId, voice }) => [beatId, voice.voiceId]));

describe("who speaks how", () => {
  it("gives each speaker a voice of their own, and none of them changes when another arrives", () => {
    const names = ["Gail", "Bruno", "Percy", "Captain", "Analyst", "Director"];
    const beats = names.map((name, at) => beat(`b${at}`, "Hello.", name));
    const before = voicesOf(beats);
    expect(new Set(before.values()).size).toBe(names.length);
    const after = voicesOf([...beats, beat("b9", "Hi.", "Mother"), beat("b91", "Again.", "GAIL (V.O.)"), beat("b92", "Later that day.")]);
    for (const [id, voice] of before) expect(after.get(id)).toBe(voice);
    expect(after.get("b91")).toBe(before.get("b0"));
    expect(after.get("b92")).toBe("af_heart");
  });

  it("goes by what this film says before what somebody's sheet says, and says one line at a pace of its own", () => {
    const gail = entity("character", "gail", { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", voice: { engine: "scratch", voiceId: "af_kore", speed: 1 } });
    const film = (voices?: DataOf<"project">["voices"]) => entity("project", "p", { ...(project.data as DataOf<"project">), ...(voices && { voices }) });
    const slow = beat("b2", "Again.", "GAIL (V.O.)");
    const heard = (voices?: DataOf<"project">["voices"]) => unsaidLines([film(voices), scene(), gail, beat("b1", "Hello.", "Gail"), { ...slow, data: { ...slow.data, pace: 0.8 } } as Entity]).map(({ voice }) => [voice.voiceId, voice.speed]);
    expect(heard()).toEqual([["af_kore", 1], ["af_kore", 0.8]]);
    expect(heard({ gail: { voiceId: "bf_emma", speed: 0.9 } })).toEqual([["bf_emma", 0.9], ["bf_emma", 0.72]]);
    // Her id is "gail" here. A voice from before she was in the cast has her name, and counts until she has one by her id.
    const later = { ...gail, id: "c7" } as Entity;
    const by = (voices: DataOf<"project">["voices"]) => unsaidLines([film(voices), scene(), later, beat("b1", "Hello.", "Gail")]).map(({ voice }) => voice.voiceId);
    expect(by({ gail: { voiceId: "bf_emma", speed: 1 } })).toEqual(["bf_emma"]);
    expect(by({ gail: { voiceId: "bf_emma", speed: 1 }, c7: { voiceId: "af_bella", speed: 1 } })).toEqual(["af_bella"]);
  });

  it("gives a woman a woman's voice and a man a man's, as far as anybody can tell", () => {
    const does = (id: string, speaker: string, action: string) => entity("beat", id, { sceneId: "s", order: `a${id}`, line: "Hello.", action, advance: { type: "auto" }, gapFrames: 0, alternates: [], speaker });
    const person = (id: string, name: string, description: string) => entity("character", id, { name, description, notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
    const sounds = (entities: Entity[]) => [...voicesOf(entities).values()].map((voiceId) => voiceId[1]);
    expect(sounds(["Gail", "Bruno", "GRANDMA", "Mr. Rose", "Elon Musk", "Grace Miller (V.O.)"].map((name, at) => beat(`b${at}`, "Hello.", name)))).toEqual(["f", "m", "f", "m", "m", "f"]);
    // Her sheet knows better than her name, and the directions help where the name says nothing.
    expect(sounds([person("c1", "Billy", "A camera operator in her fifties. She never smiles."), beat("b1", "Hello.", "Billy"), does("b2", "Host", "She doesn’t look at her card."), does("b3", "Kroft", "His thumb presses the button.")])).toEqual(["f", "f", "m"]);
    // Six women share five voices before one of them sounds like a man.
    expect(sounds(["Anna", "Betty", "Clara", "Doris", "Emma", "Flora"].map((name, at) => beat(`b${at}`, "Hello.", name)))).toEqual(["f", "f", "f", "f", "f", "f"]);
  });

  it("picks from the voices the studio has", () => {
    const known = VOICES.map(({ voiceId }) => voiceId);
    expect(POOL.filter((id) => !known.includes(id))).toEqual([]);
    expect(known).toContain("af_heart");
  });
});

describe("what still has to be said", () => {
  it("skips signs, directions and empty lines", () => {
    expect([...voicesOf([beat("b1", "WE REGRET ASKING.", "On screen"), beat("b2", "(He waits.)"), beat("b3", ""), beat("b4", "Now.")]).keys()]).toEqual(["b4"]);
  });

  it("plays a line as somebody directed it, for as long as it says those words in that voice", () => {
    const line = { ...beat("b1", "Hello.", "Gail"), data: { ...beat("b1", "Hello.", "Gail").data, voiceAssetId: "vsad" } } as Entity;
    const [voice] = voicesOf([line]).values();
    const sad = said("sad", "Hello.", voice ?? "");
    const directed = { ...sad, data: { ...sad.data, input: { ...(sad.data as DataOf<"job">).input, beatId: "b1", emotion: "sad" } } } as Entity;
    const heard = (...entities: Entity[]) => buildFilm([project, scene(), ...entities]).sounds.map(({ assetId }) => assetId);
    const plain = [said("plain", "Hello.", voice ?? ""), sound("vplain")];
    // The plain one is older and says the same, and would otherwise go first.
    expect(heard(line, ...plain, directed, sound("vsad"))).toEqual(["vsad"]);
    expect(unsaidLines([project, scene(), line, directed, sound("vsad")])).toEqual([]);
    // Nobody put it on this other line, so that one is said plainly, also with the same words.
    const other = beat("b2", "Hello.", "Gail");
    expect(heard(other, directed, sound("vsad"))).toEqual([]);
    expect(heard(other, ...plain, directed, sound("vsad"))).toEqual(["vplain"]);
    // Other words, or another voice for her, and it is only an old sound.
    const changed = { ...line, data: { ...line.data, line: "Goodbye." } } as Entity;
    expect(unsaidLines([project, scene(), changed, directed, sound("vsad")]).map(({ text }) => text)).toEqual(["Goodbye."]);
    const another = voice === "bf_emma" ? "af_kore" : "bf_emma";
    const gail = entity("character", "gail", { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", voice: { engine: "scratch", voiceId: another, speed: 1 } });
    expect(unsaidLines([project, scene(), gail, line, directed, sound("vsad")]).map(({ voice: next }) => next.voiceId)).toEqual([another]);
  });

  it("leaves an approved scene with the voice it has, and gives one to a line without any", () => {
    const lines = unsaidLines([project, scene("approved"), beat("b1", "Old.", "Gail"), beat("b2", "Bare.", "Gail"), said("1", "Old.", "am_onyx"), sound("v1")]);
    expect(lines.map(({ beatId }) => beatId)).toEqual(["b2"]);
  });

  it("keeps two people of one name apart", () => {
    const gail = (id: string, voiceId: string) =>
      entity("character", id, { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], voice: { engine: "scratch", voiceId, speed: 1 }, likeness: "fictional" });
    const linked = (id: string, characterId: string) => {
      const made = beat(id, "Hello.", "Gail");
      return made.kind === "beat" ? { ...made, data: { ...made.data, characterId } } : made;
    };
    const voices = voicesOf([gail("c1", "af_bella"), gail("c2", "bm_george"), linked("b1", "c1"), linked("b2", "c2")]);
    expect([...voices.values()]).toEqual(["af_bella", "bm_george"]);
  });

  it("does not use a sample from outside the project", () => {
    const sample = { ...said("1", "Now.", "af_heart"), projectId: null };
    expect(unsaidLines([project, scene(), beat("b1", "Now."), sample, sound("v1")])).toHaveLength(1);
  });

  it("leaves out someone who is in another project's cast", () => {
    const gail = (projectId: string | null, voiceId: string) => ({
      ...entity("character", `c${voiceId}`, { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], voice: { engine: "scratch", voiceId, speed: 1 }, likeness: "fictional" }),
      projectId,
    });
    const line = beat("b1", "Hello.", "Gail");
    const [other, ours, later] = [gail("q", "af_bella"), gail(null, "bm_george"), gail("p", "bm_lewis")];
    expect(voicesOf([other, line]).get("b1")).toBe(voicesOf([line]).get("b1"));
    expect(voicesOf([other, later, ours, line]).get("b1")).toBe("bm_george");
  });

  it("falls through to a sound that is still there, and asks again when none is", () => {
    const gone = { ...sound("v1"), deleted: true };
    const [first, second] = [said("1", "Now.", "af_heart"), said("2", "Now.", "af_heart")];
    const all = [project, scene(), beat("b1", "Now."), first, gone];
    expect(unsaidLines(all)).toHaveLength(1);
    expect(unsaidLines([...all, second, sound("v2")])).toEqual([]);
    expect(buildFilm([...all, second, sound("v2")]).sounds.map(({ assetId }) => assetId)).toEqual(["v2"]);
  });

  it("speaks over an imported film only when its sound is muted", () => {
    const film = (muted: boolean): Entity[] => {
      const track = { id: "t", name: "", role: "dialogue" as const, gainDb: 0, muted, solo: false, clips: [{ assetId: "v9", at: 0, in: 0, frames: 48, gainDb: 0, fadeIn: 0, fadeOut: 0 }] };
      const cut = entity("cut", "x", {
        name: "", number: 1, status: "ready", format: { width: 1920, height: 1080, fps: 24 }, basis: {},
        sections: [{ id: "c", type: "card", frames: 48, template: "title", text: {} }], mix: { tracks: [track], scores: [], duckDb: 0, targetLufs: -14 },
      });
      const from = scene();
      return [project, from.kind === "scene" ? { ...from, data: { ...from.data, source: { cutId: "x", start: 0, end: 48 } } } : from, cut, beat("b1", "Now."), sound("v9")];
    };
    expect(unsaidLines(film(false))).toEqual([]);
    expect(unsaidLines(film(true))).toHaveLength(1);
    expect(buildFilm([...film(true), said("1", "Now.", "af_heart"), sound("v1")]).sounds.map(({ assetId }) => assetId)).toEqual(["v1"]);
  });

  describe("a paid recording", () => {
    const paid = (line: string) => entity("job", "g", { type: "generate", input: { quoteId: "q", beatId: "b1", line, recipe: {} }, status: "succeeded", result: { assetId: "v8" }, attempt: 1 });
    const recorded = (() => {
      const made = sound("v8");
      return made.kind === "asset" ? { ...made, data: { ...made.data, origin: "generated" as const } } : made;
    })();
    const placed = (line: string) => {
      const made = beat("b1", line);
      return made.kind === "beat" ? { ...made, data: { ...made.data, voiceAssetId: "v8" } } : made;
    };
    const heard = (...entities: Entity[]) => buildFilm([project, scene(), recorded, ...entities]).sounds.map(({ assetId }) => assetId);

    it("is heard for its own words, however they are punctuated", () => {
      expect(heard(placed("Its ten, Dave."), paid("It’s ten. Dave!"))).toEqual(["v8"]);
    });

    it("stays when only a direction changes, which nobody says", () => {
      expect(heard(placed("(quietly) It’s ten, Dave."), paid("(whispers) It’s ten, Dave. [beat]"))).toEqual(["v8"]);
    });

    it("gives way to the scratch voice when the words change", () => {
      const changed = placed("It’s eleven, Dave.");
      expect(heard(changed, paid("It’s ten, Dave."))).toEqual([]);
      expect(unsaidLines([project, scene(), recorded, changed, paid("It’s ten, Dave.")])).toHaveLength(1);
      expect(heard(changed, paid("It’s ten, Dave."), said("1", "It’s eleven, Dave.", "af_heart"), sound("v1"))).toEqual(["v1"]);
    });

    it("keeps playing when only he knows what it says", () => {
      expect(heard(placed("Anything at all."))).toEqual(["v8"]);
    });
  });

  it("lets a voice into a scene approved in silence, and never moves anything for it", () => {
    const line = beat("b1", "And that was the last anybody saw of it.");
    const silent = buildFilm([project, scene("approved"), line]);
    const voiced = buildFilm([project, scene("approved"), line, said("1", "And that was the last anybody saw of it.", "af_heart"), sound("v1")]);
    expect(voiced.sounds).toHaveLength(1);
    expect(voiced.beats.map(({ frames }) => frames)).toEqual(silent.beats.map(({ frames }) => frames));
  });

  it("is quick with thousands of voices behind it", () => {
    const beats = Array.from({ length: 500 }, (_, at) => beat(`b${String(at).padStart(3, "0")}`, `Line ${at}`, `P${at % 5}`));
    const jobs = Array.from({ length: 5000 }, (_, at) => said(String(at), `Take ${at}`, "am_puck"));
    const all = [project, scene(), ...beats, ...jobs];
    const rounds = Array.from({ length: 20 }, () => {
      const start = performance.now();
      buildFilm(all);
      return performance.now() - start;
    });
    // It takes about a millisecond. The best round is the one no other work got in the way of.
    expect(Math.min(...rounds)).toBeLessThan(8);
  });
});

describe("a take with its own sound", () => {
  const pinned = (status: DataOf<"scene">["status"], line = "Now.") => {
    const spoken = beat("b1", line, "Gail");
    const own = spoken.kind === "beat" ? { ...spoken, data: { ...spoken.data, voiceAssetId: "v1" } } : spoken;
    const recipe = { provider: "", model: "", prompt: "", params: {}, referenceAssetIds: [] };
    return [
      project, scene(status), own, said("1", "Now.", "am_onyx"), sound("v1"),
      entity("shot", "h1", { sceneId: "s", order: "a0", beatIds: ["b1"], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48, pickedTakeId: "t1" }),
      entity("take", "t1", { shotId: "h1", number: 1, assetId: "m1", recipe, status: "picked" }),
      entity("asset", "m1", { sha256: "m1", name: "m1", mime: "video/mp4", bytes: 1, media: "video", frames: 48, fps: 24, rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { peaks: "p1" } }),
    ];
  };
  const heard = (entities: Entity[]) => buildFilm(entities).sounds.map(({ assetId }) => assetId);

  it("never replaces the voice that was pinned when the scene was approved", () => {
    expect(heard(pinned("approved"))).toEqual(["v1"]);
  });

  it("is heard instead of a scratch voice while the scene is still open", () => {
    expect(heard(pinned("open"))).toEqual(["m1"]);
    expect(heard(pinned("revise"))).toEqual(["m1"]);
  });
});
