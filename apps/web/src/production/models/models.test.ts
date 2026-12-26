import { describe, expect, it } from "vitest";
import registry from "../../../../../providers/registry.json" with { type: "json" };
import { clipModelAt, clipModelsIn, elsewhere, filmers, fullName, type Materials, missingFor, type Model, modelNamed, models, PROVIDER, roleLabel, roleOf, savedFor, settingsFor } from "./models";

const all: Materials = { start: "still", people: ["face", "other"], places: ["room"], videos: ["walk", "turn"], voice: "said", audio: ["hum"] };
const model = (id: string): Model => modelNamed(id) ?? expect.fail(`There is no ${id}.`);
const rolesIn = (one: Model, materials: Materials) => settingsFor(one, 4, "16:9", materials).params.roles;
const provider = (endpoints: Record<string, unknown>, id = "fal") => ({ id, http: { baseUrl: "https://example.com", dialect: { endpoints } } });
const only = (raw: object): Model => clipModelsIn(provider({ "maker/model/video": raw }))[0] ?? expect.fail("It makes no clips.");
const LENGTH = { from: 3, to: 10, usual: 5 };

describe("clips to follow", () => {
  it("go to a model that takes them, in their order and once each, in the mode for it", () => {
    for (const id of ["kling4_0", "kling_4_0_flash"]) {
      const { params, referenceAssetIds } = settingsFor(model(id), 4, "16:9", all);
      expect(params, id).toMatchObject({ mode: "reference-to-video", roles: { still: "start_image", face: "image_references", other: "image_references", walk: "video_references", turn: "video_references" } });
      expect(referenceAssetIds).toEqual(["still", "face", "other", "walk", "turn"]);
      expect(settingsFor(model(id), 4, "16:9", { people: [], places: [], videos: ["walk"] }).params.mode).toBe("reference-to-video");
    }
    const { referenceAssetIds, params } = settingsFor(model("seedance_2_5"), 4, "16:9", { ...all, videos: ["turn", "walk", "turn"] });
    expect(referenceAssetIds).toEqual(["still", "face", "other", "room", "turn", "walk", "said", "hum"]);
    expect(params).toMatchObject({ mode: "omni_reference", roles: { said: "audio_references", hum: "audio_references" } });
  });

  it("stay here for a model that doesn't, and change nothing without any", () => {
    expect(rolesIn(model("veo3_1"), all)).toEqual({ still: "start_image" });
    expect(rolesIn(model("intone"), all)).toEqual({ face: "image_references", still: "image_references", said: "audio_references" });
    for (const one of models) expect(settingsFor(one, 4, "16:9", { ...all, videos: [], audio: [] }), one.id).toEqual(settingsFor(one, 4, "16:9", { start: "still", people: ["face", "other"], places: ["room"], voice: "said" }));
  });

  it("take the place of the last frame where one mode can't have both", () => {
    expect(rolesIn(model("kling4_0"), { ...all, end: "last" })).not.toHaveProperty("last");
    expect(rolesIn(model("kling4_0"), { ...all, videos: [], end: "last" })).toEqual({ still: "start_image", last: "end_image" });
    expect(rolesIn(model("seedance_2_5"), { ...all, end: "last" })).toMatchObject({ last: "end_image", walk: "video_references" });
  });
});

/** What each model gets of a shot that was filmed in 3D, by its own rules. Whoever isn't here follows nothing. */
const STAGED: Materials = { start: "still1", end: "next", stills: ["still2", "still3"], previs: "staging", people: ["face"], places: ["room"], videos: ["walk"] };
const BY_REFERENCE = { still1: "image_references", still2: "image_references", still3: "image_references", face: "image_references", staging: "video_references", walk: "video_references" };
describe("a shot in 3D", () => {
  it.each([
    ["happy_wan", "generate", BY_REFERENCE],
    ["happy_wan_prime", "generate", BY_REFERENCE],
    ["kling4_0", "reference-to-video", BY_REFERENCE],
    ["kling_4_0_flash", "reference-to-video", BY_REFERENCE],
    ["muse_video_2_0", "generate", BY_REFERENCE],
    ["seedance_2_5", "omni_reference", { still1: "start_image", next: "end_image", still2: "image_references", still3: "image_references", face: "image_references", room: "image_references", staging: "video_references", walk: "video_references" }],
    ["veo3_1", undefined, { still1: "start_image" }],
    ["veo3_1_lite", undefined, { still1: "start_image", next: "end_image" }],
    ["kling3_0", undefined, { still1: "start_image", next: "end_image" }],
    ["kling/v4/image-to-video", undefined, { still1: "start_image_url", next: "end_image_url" }],
  ])("goes to %s by its own rules", (id, mode, roles) => {
    const { params, referenceAssetIds } = settingsFor(model(id), 4, "16:9", STAGED);
    expect([params.mode, params.roles]).toEqual([mode, roles]);
    expect(referenceAssetIds).toEqual(Object.keys(roles));
  });

  it("goes to Kie by what its entry lists, and never with a first frame beside a clip for Happy Wan", () => {
    const [keyframes, references, wan] = clipModelsIn(registry.providers.find(({ id }) => id === "kie")) as [Model, Model, Model];
    expect(rolesIn(keyframes, STAGED)).toEqual({ still1: "first_frame_url", next: "last_frame_url" });
    expect(rolesIn(references, STAGED)).toEqual({ still1: "input_urls", still2: "input_urls", still3: "input_urls", face: "input_urls", staging: "reference_video_urls", walk: "reference_video_urls" });
    expect(rolesIn(wan, STAGED)).toEqual({ still1: "input_urls", still2: "input_urls", still3: "input_urls", staging: "reference_video_urls", walk: "reference_video_urls" });
    expect(rolesIn(wan, { start: "still1", people: [], places: [], videos: ["walk"] })).toEqual({ still1: "input_urls", walk: "reference_video_urls" });
  });

  it("never sends a clip where none is taken, nor a frame beside one where only one of them is, for every model there is", () => {
    for (const one of [...models, ...elsewhere].filter(({ makes }) => makes === "video")) {
      const uses = Object.values((rolesIn(one, STAGED) ?? {}) as Record<string, string>).map(roleOf);
      if (!one.accepts.video_references) expect(uses, one.id).not.toContain("video_references");
      else if (one.id !== "seedance_2_5") expect(uses.filter((use) => use === "start_image" || use === "end_image"), one.id).toEqual([]);
      if (/happy_?wan/.test(one.id)) expect(rolesIn(one, { ...STAGED, previs: undefined }), one.id).not.toMatchObject({ still1: "start_image" });
    }
  });

  it("leaves the sound of a clip and of the take alone", () => {
    // Kling makes the sound with the picture, and has no switch that somebody could have thrown here.
    expect(Object.keys(settingsFor(model("kling4_0"), 4, "16:9", STAGED).params).toSorted()).toEqual(["aspect_ratio", "duration", "mode", "resolution", "roles"]);
    expect(settingsFor(model("happy_wan"), 4, "16:9", STAGED).params.generate_audio).toBe(true);
    expect(settingsFor(model("happy_wan"), 4, "16:9", { ...STAGED, voice: "said" }).params.generate_audio).toBe(false);
  });

  it("ends on a later still of its own only where nobody can say when that comes", () => {
    const own = { ...STAGED, end: "still3" };
    expect(rolesIn(model("seedance_2_5"), own)).toMatchObject({ still3: "image_references" });
    expect(rolesIn(model("veo3_1_lite"), own)).toEqual({ still1: "start_image", still3: "end_image" });
  });
});

describe("a provider in the registry", () => {
  it("has its clip models found by the length they can have, under their own names", () => {
    const found = clipModelsIn(provider({
      "google/nano-banana-3": { settings: { resolution: { options: ["1K"], usual: "1K" } }, files: { image_urls: { most: 10, isList: true } }, price: {} },
      "kling/v4/image-to-video": { settings: { duration: LENGTH, resolution: { options: ["720p", "1080p"], usual: "1080p" } }, files: { start_image_url: { most: 1, isNeeded: true } }, price: {} },
      "maker/lengths": { label: "Lengths", good: "Short ones.", settings: { duration: { options: ["10", "5"], usual: "5" } }, files: {} },
    }));
    expect(found).toMatchObject([
      { id: "kling/v4/image-to-video", name: "Kling v4", seconds: [3, 10], needsStart: true, isPricedHere: true, set: { resolution: "720p" } },
      { id: "maker/lengths", name: "Lengths", good: "Short ones.", seconds: [5, 10], needsStart: false, isPricedHere: false },
    ]);
    expect(found[1]).not.toHaveProperty("set");
    expect(clipModelsIn({ id: "elevenlabs" })).toEqual([]);
  });

  it("gets each file under its own word for it, and no more than it takes", () => {
    const one = only({ settings: { duration: LENGTH }, files: { start_image_url: { most: 1 }, end_image_url: { most: 1 }, image_urls: { most: 1, isList: true }, video_url: { most: 1 }, audio_urls: { most: 2, isList: true } } });
    expect(rolesIn(one, { ...all, end: "last" })).toEqual({ still: "start_image_url", last: "end_image_url", face: "image_urls", walk: "video_url", said: "audio_urls", hum: "audio_urls" });
    expect(missingFor(one, { people: [], places: [] })).toBeUndefined();
    const plain = only({ settings: { duration: LENGTH }, files: { image_references: {}, video_references: {}, audio_references: {} } });
    expect(rolesIn(plain, all)).toEqual({ face: "image_references", other: "image_references", room: "image_references", walk: "video_references", turn: "video_references", said: "audio_references", hum: "audio_references" });
  });

  it("gets one of the lengths it lists, spelled as it spells it", () => {
    const one = only({ settings: { duration: { options: ["10", "5"], usual: "5" }, aspect_ratio: { options: ["16:9", "9:16"], usual: "16:9" } }, files: {} });
    expect([2, 5, 6, 60].map((seconds) => settingsFor(one, seconds, "9:16", all).params)).toEqual(["5", "5", "10", "10"].map((duration) => ({ duration, aspect_ratio: "9:16" })));
    expect(savedFor(one, { duration: 10, aspect_ratio: "4:3" })).toEqual({ duration: "10" });
  });

  it("is sent only what its entry allows, for every model there is", () => {
    expect(elsewhere.length).toBeGreaterThan(0);
    for (const one of elsewhere) {
      const { params, referenceAssetIds } = settingsFor(one, 5, "9:16", { ...all, end: "last", people: ["a", "b", "c", "d"], videos: ["v", "w", "x", "y"] });
      const uses = Object.values(params.roles as Record<string, string>);
      expect(Object.keys(params.roles as object), one.id).toEqual(referenceAssetIds);
      for (const [role, most] of Object.entries(one.most ?? {})) expect(uses.filter((use) => roleOf(use) === role).length, `${one.id} ${role}`).toBeLessThanOrEqual(most);
      for (const use of uses) expect(Object.values(one.uses ?? {}), one.id).toContain(use);
    }
    // As it always was at fal.
    const kling = settingsFor(model("kling/v4/image-to-video"), 4.2, "9:16", { ...all, end: "last" });
    expect(kling).toEqual({ params: { resolution: "720p", duration: 5, roles: { still: "start_image_url", last: "end_image_url" } }, referenceAssetIds: ["still", "last"] });
    expect(missingFor(model("kling/v4/image-to-video"), { people: [], places: [] })).toBe("Needs a picture to start on.");
  });

  it("isn't offered to anybody until it is switched on, and is ready for that", () => {
    const entry = registry.providers.find(({ id }) => id === "kie");
    expect(entry?.enabledByDefault).toBe(false);
    expect(elsewhere.map((one) => one.provider)).not.toContain("kie");
    expect(filmers).toEqual(["higgsfield", "fal"]);
    expect([clipModelAt("kie"), modelNamed("kie/kling-4.0/keyframe-to-video")]).toEqual([undefined, undefined]);
    const found = clipModelsIn(entry);
    expect(found.map((one) => [one.id, fullName(one)])).toEqual([
      ["kie/kling-4.0/keyframe-to-video", "Kling 4.0 at Kie AI"],
      ["kie/kling-4.0/reference-to-video", "Kling 4.0 Reference at Kie AI"],
      ["kie/happywan/video", "HappyWan at Kie AI"],
    ]);
    const [keyframes, references] = found as [Model, Model];
    expect(rolesIn(keyframes, { ...all, end: "last" })).toEqual({ still: "first_frame_url", last: "last_frame_url" });
    expect(rolesIn(references, { ...all, end: "last" })).toEqual({ still: "first_frame_url", face: "input_urls", other: "input_urls", walk: "reference_video_urls", turn: "reference_video_urls" });
    expect(["first_frame_url", "last_frame_url", "input_urls", "reference_video_urls"].map(roleOf)).toEqual(["start_image", "end_image", "image_references", "video_references"]);
  });

  it("is named beside a model that others have too, once", () => {
    expect(fullName(model("kling/v4/image-to-video"))).toBe("Kling v4 at fal.ai");
    expect(fullName({ ...model("kling/v4/image-to-video"), name: "Kling v4 (fal.ai)" })).toBe("Kling v4 (fal.ai)");
    expect(fullName(model("kling4_0"))).toBe("Kling 4.0");
    // An id says who it is from, so no two may share one.
    const ids = [...models, ...elsewhere].map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(models.every((one) => one.provider === PROVIDER)).toBe(true);
  });
});

it("says what a file is for in words, whoever gets it", () => {
  const words = ["start_image", "start_image_url", "end_image_url", "image_urls", "image_references", "video_url", "video_urls", "video_references", "audio_url", "audio_references", "mask"];
  expect(words.map((word) => roleLabel(roleOf(word)))).toEqual(["Start frame", "Start frame", "End frame", "Reference image", "Reference image", "Video reference", "Video reference", "Video reference", "Audio reference", "Audio reference", "Reference"]);
});

describe("a setting saved on a shot", () => {
  const one = only({ settings: { duration: LENGTH, resolution: { options: ["720", "1080"], usual: "720" }, generate_audio: { usual: true } }, files: {} });
  const kept = (saved: Record<string, unknown>, by = one) => savedFor(by, saved);

  it("is a length only as whole seconds that the model can make, whoever wrote it down", () => {
    for (const duration of [3, 10, "7", " 7 "]) expect(kept({ duration })).toEqual({ duration: Number(duration) });
    for (const duration of [2, 11, 4.5, "4.5", "7s", "0x7", "7e0", "", " ", true, null, [5], {}, NaN, Infinity]) expect(kept({ duration }), String(duration)).toEqual({});
  });

  it("is one of the choices as it is spelled there, and a switch is only on or off", () => {
    expect(kept({ resolution: 1080, generate_audio: false })).toEqual({ resolution: "1080", generate_audio: false });
    for (const resolution of [2160, true, null, ["1080"]]) expect(kept({ resolution })).toEqual({});
    for (const generate_audio of ["true", "false", 1, 0, null]) expect(kept({ generate_audio })).toEqual({});
    const listed = only({ settings: { duration: { options: ["10", "5"], usual: "5" } }, files: {} });
    expect([kept({ duration: 5 }, listed), kept({ duration: "10" }, listed), kept({ duration: 7 }, listed)]).toEqual([{ duration: "5" }, { duration: "10" }, {}]);
    // The catalogue's own are counted, not spelled.
    const { duration } = model("veo3_1").accepts;
    expect(duration?.options).toContain("8");
    expect(kept({ duration: "8" }, model("veo3_1"))).toEqual({ duration: 8 });
  });
});
