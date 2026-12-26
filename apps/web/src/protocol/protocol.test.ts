import { describe, expect, expectTypeOf, it } from "vitest";
import { compareRank, credits, type JobInputs, newId, type PaidStep, parseEntity, type PatchOf, type QuoteRequest, quoteRequest, rankBetween } from "./index";

const envelope = {
  id: "s1",
  projectId: "p1",
  rev: 3,
  deleted: false,
  updatedAt: "2026-12-21T00:00:00Z",
  updatedBy: { type: "owner", name: "Director" },
};
const scene = { order: "a0", title: "The tree", status: "open", action: "", sound: "" };

describe("parseEntity", () => {
  it("types data by kind", () => {
    const entity = parseEntity({ ...envelope, kind: "scene", data: scene });
    if (entity?.kind !== "scene") throw new Error("expected a scene");
    expectTypeOf(entity.data.status).toEqualTypeOf<"open" | "revise" | "approved">();
    expect(entity.data.title).toBe("The tree");
  });

  it("skips a bad value or a kind from a newer server instead of failing", () => {
    expect(parseEntity({ ...envelope, kind: "scene", data: { ...scene, status: "maybe" } })).toBeNull();
    expect(parseEntity({ ...envelope, kind: "hologram", data: {} })).toBeNull();
    expect(parseEntity("nope")).toBeNull();
  });

  it("reads what a critic offers for a take, and what a filter had against a paid job, by the studio's own words", () => {
    const take = { shotId: "s", number: 1, status: "ready", recipe: { provider: "fal", model: "m", prompt: "", params: {}, referenceAssetIds: [] } };
    const judged = (critic: object) => parseEntity({ ...envelope, kind: "take", data: { ...take, critic: { why: "", ...critic } } });
    expect(judged({ fix: "postfx", fixNote: "The lamp flickers.", frames: [6, 12] })).toMatchObject({ data: { critic: { fix: "postfx", frames: [6, 12] } } });
    for (const wrong of [{ fix: "somebody else" }, { frames: [12, 12] }, { frames: [12] }, { frames: [-1, 3] }, { frames: [0, 2 ** 32] }]) expect(judged(wrong), JSON.stringify(wrong)).toBeNull();
    const paid = (moderation: string) => parseEntity({ ...envelope, kind: "job", data: { type: "generate", input: {}, status: "failed", attempt: 1, paid: { provider: "fal", model: "m", quoteCenticredits: 1, reservedCenticredits: 0, state: "failed", moderation } } });
    for (const word of ["nsfw", "content_policy", "ip_detected", "safety_filter"]) expect(paid(word)).toMatchObject({ data: { paid: { moderation: word } } });
    expect(paid("too loud")).toBeNull();
  });

  it("reads a project's target length, which is a whole number of frames", () => {
    const data = {
      type: "commercial",
      title: "The Window",
      stage: "idea",
      workspace: "studio",
      fps: 24,
      aspect: "16:9",
      archived: false,
    };
    const read = (extra: object) =>
      parseEntity({ ...envelope, kind: "project", data: { ...data, ...extra } });
    expect(read({})).not.toBeNull();
    expect(read({ targetFrames: 720 })?.data).toMatchObject({ targetFrames: 720 });
    expect(read({ targetFrames: 0 })).toBeNull();
  });

  it("reads which part of a film a Short is, and leaves a whole cut without one", () => {
    const data = { name: "Short 1", number: 2, status: "draft", sections: [], mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 }, format: { width: 1080, height: 1920, fps: 24 }, basis: {} };
    const read = (extra: object) => parseEntity({ ...envelope, kind: "cut", data: { ...data, ...extra } });
    expect(read({})?.data).not.toHaveProperty("clip");
    expect(read({ clip: { fromFrame: 0, toFrame: 288 } })?.data).toMatchObject({ clip: { fromFrame: 0, toFrame: 288 } });
    for (const clip of [{ fromFrame: -1, toFrame: 48 }, { fromFrame: 0, toFrame: 0 }, { fromFrame: 0.5, toFrame: 48 }, { fromFrame: 0 }]) expect(read({ clip })).toBeNull();
    // It ends after it starts, and both fit in what the studio keeps.
    for (const [fromFrame, toFrame] of [[1, 1], [2, 1], [0, 4_294_967_296], [4_294_967_296, 4_294_967_297]]) expect(read({ clip: { fromFrame, toFrame } })).toBeNull();
    expect(read({ clip: { fromFrame: 4_294_967_294, toFrame: 4_294_967_295 } })).not.toBeNull();
  });

  it("keeps what says that money needs the director", () => {
    const paid = {
      provider: "higgsfield",
      model: "kling",
      quoteCenticredits: 400,
      reservedCenticredits: 0,
      chargedCenticredits: 500,
      state: "succeeded",
      stoppedProvider: true,
    };
    const job = { type: "generate", input: {}, status: "succeeded", attempt: 1, paid };
    expect(parseEntity({ ...envelope, kind: "job", data: job })?.data).toMatchObject({ paid });
    const approval = {
      provider: "higgsfield",
      shotIds: [],
      standing: true,
      capCenticredits: 20_000,
      basis: "",
      status: "approved",
      expiresAt: "2026-12-31T23:59:59Z",
      reservedCenticredits: 0,
      spentCenticredits: 0,
      reason: "Testing",
    };
    expect(parseEntity({ ...envelope, kind: "approval", data: approval })?.data).toMatchObject({ standing: true });
  });

  it("reads a character from before sheets, and one with everything on its sheet", () => {
    const old = { name: "Bruno", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["a"], likeness: "consented" };
    const full = {
      ...old,
      sheet: [
        { id: "1", place: "front", assetId: "a", candidateIds: ["b"], outfitId: "o" },
        { id: "2", place: "face", feeling: "angry", label: "Furious", candidateIds: [] },
      ],
      outfits: [{ id: "o", name: "Robe", words: "Blue" }],
      usualOutfitId: "o",
      propIds: ["s"],
      colors: [{ name: "Skin", hex: "#ffccaa" }],
      heightCm: 183,
      backstory: "", mood: "", wants: "", relations: "", speechStyle: "",
      catchphrases: ["Hey"], neverSays: ["Synergy"], sayAs: [{ word: "Percy", as: "PER-see" }],
      productionVoice: { provider: "elevenlabs", voiceId: "v", model: "m", params: { stability: 0.5 }, direction: "Dry" },
      recipes: [{ id: "r", provider: "p", model: "m", words: "", params: {}, referenceAssetIds: ["a"], proofAssetId: "t" }],
      proposals: [{ id: "p", field: "mood", text: "Tired", author: { type: "agent", name: "crew" } }],
    };
    for (const data of [old, full]) expect(parseEntity({ ...envelope, kind: "character", data })?.data).toEqual(data);
  });

  it("reads an end card from before cards had types", () => {
    const file = "01a29cb8-190a-7405-b935-652e28049bbf";
    const kit = {
      name: "Al Dente",
      version: 2,
      previousId: "v1",
      productId: "v1",
      workspace: "private",
      iconAssetId: "i",
      logoAssetIds: [],
      colors: [],
      fonts: [],
      voice: "",
      claims: [],
      bannedWords: [],
      endCards: [file, "Pasta night.", { assetId: file }, { text: file }],
      sonicAssetIds: [],
    };
    const read = parseEntity({ ...envelope, kind: "brand", data: kit });
    expect(read?.data).toMatchObject({
      previousId: "v1",
      productId: "v1",
      workspace: "private",
      iconAssetId: "i",
      endCards: [{ assetId: file }, { text: "Pasta night." }, { assetId: file }, { text: file }],
    });
  });

  it("reads a cut with everything on it, and one from before", () => {
    const mix = { tracks: [], scores: [], duckDb: -12, targetLufs: -16 };
    const old = {
      name: "Rough",
      number: 1,
      status: "draft",
      sections: [{ type: "clip", id: "a", frames: 24, assetId: "v", in: 0, fit: "cover", muted: false }],
      mix,
      format: { width: 1920, height: 1080, fps: 24 },
      basis: {},
    };
    const full = {
      ...old,
      sections: [
        { ...old.sections[0], focus: { x: 0.5, y: 0.2 }, hold: true },
        { type: "still", id: "b", frames: 24, assetId: "p", focus: { x: 0, y: 1 } },
        { type: "card", id: "c", frames: 24, template: "end", text: {}, logoAssetId: "l", fontAssetId: "f" },
      ],
      mix: { ...mix, stops: [{ at: 0, frames: 12 }] },
      signs: [{ id: "s", at: 0, frames: 24, template: "clock", text: { time: "10:00" } }],
      captions: [{ id: "k", at: 0, frames: 24, text: "Ten." }],
      soundCheck: { at: "2026-12-22T10:00:00Z", note: "Good" },
    };
    const read = (data: object) => parseEntity({ ...envelope, kind: "cut", data })?.data;
    expect(read(old)).toEqual(old);
    expect(read(full)).toEqual(full);
  });

  it("asks for a price the way the server reads it", () => {
    expectTypeOf<QuoteRequest>().toHaveProperty("id");
    expectTypeOf<JobInputs["generate"]>().toHaveProperty("quoteId");
    expectTypeOf<JobInputs>().toHaveProperty("quote");
    expectTypeOf<{ type: "unclear"; error: string; result: { assetId: string } }>().toExtend<PaidStep>();
    const recipe = { provider: "elevenlabs", model: "v3", prompt: "Ten.", params: {}, referenceAssetIds: [] };
    const items = [{ shotId: "s1", recipe }, { beatId: "b1", recipe }];
    expect(quoteRequest.parse({ id: "q1", projectId: "p1", items }).items).toEqual(items);
    expectTypeOf<{ text: string; voice: JobInputs["voice"]["voice"] }>().toExtend<JobInputs["voice"]>();
  });

  it("allows null in a patch only for optional fields", () => {
    expectTypeOf<PatchOf<"scene">["frameAssetId"]>().toEqualTypeOf<string | null | undefined>();
    expectTypeOf<PatchOf<"scene">["title"]>().toEqualTypeOf<string | undefined>();
  });
});

describe("rank", () => {
  it("always finds room between neighbors", () => {
    const first = rankBetween(null, null);
    let last = rankBetween(first, null);
    expect(first).toBe("a0");
    for (let step = 0; step < 50; step += 1) {
      const middle = rankBetween(first, last);
      expect(compareRank(first, middle)).toBe(-1);
      expect(compareRank(middle, last)).toBe(-1);
      last = middle;
    }
  });
});

describe("newId", () => {
  it("makes UUIDv7s that sort by time", () => {
    const early = newId(1000);
    expect(early).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(early < newId(2000)).toBe(true);
  });
});

describe("credits", () => {
  it("reads as credits, not centicredits", () => {
    expect(credits(4200)).toBe("42 credits");
    expect(credits(100)).toBe("1 credit");
    expect(credits(50)).toBe("0.5 credits");
  });
});
