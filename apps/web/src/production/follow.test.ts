// What goes out for a shot that was filmed in 3D: the clip itself, the stills of its lines, and words that name each by its number.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type DataOf, type EditableKind, newId, previsMark, type PrevisSpec } from "../protocol";
import type { Store } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { previsFor } from "./follow";
import { modelNamed } from "./models/models";
import { clipsLeftOut, clipWords, isRecipeOfNow, modelFor, outboundOf, recipeFor, recipeNow } from "./recipe";

const SPEC: PrevisSpec = { version: 1, shot: { width: 1280, height: 720, fps: 24, frames: 120, framing: { size: "WS", move: "pushIn" } }, assets: [] };
const MARK = previsMark(SPEC);
let store: Store;
let studio: FakeStudio;

const file = (more: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({ sha256: newId(), name: "a", mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { proxy: "small" }, ...more });
async function add<K extends EditableKind>(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await vi.waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const shot = (id: string) => store.get("shot", id) ?? expect.fail("The shot is gone.");
const patch = (kind: "shot" | "scene" | "beat" | "asset", id: string, fields: object) => store.change("Work", (tx) => tx.patch(kind, id, fields));
const still = (id: string, shotId: string): Promise<void> => add("take", `${id}-take`, { shotId, number: 1, assetId: id, status: "ready", recipe: { provider: "codex", model: "m", prompt: "", params: { chain: { still: 1, keyframe: { frame: 0, mark: MARK } } }, referenceAssetIds: [] } });

beforeEach(async () => {
  const beat = (id: string, line: string, action: string) => ({ id, speaker: "Karen", line, action, advance: { type: "frames" as const, frames: 48 } });
  ({ store, studio } = await openFilm([{
    id: "kitchen", action: "The lid rattles.", previs: { mode: "keyframe", spec: SPEC, assetId: "clip", mark: MARK, keyframeAssetIds: ["k1"], keyframeFrames: [0] },
    beats: [beat("b1", "Is that my pot?", "Karen turns"), { ...beat("b2", "", "The lid shatters"), speaker: "", frameAssetId: "still2" }, beat("b3", "Not any more.", "She sits")],
  }]));
  await add("asset", "clip", file({ name: "The Window, 3D.mp4", origin: "render", media: "video", mime: "video/mp4", frames: 144, fps: 24, derived: {} }), null);
  for (const id of ["still1", "still2", "still3", "face"]) await add("asset", id, file({ name: `${id}.png` }), null);
  await add("asset", "k1", file({ origin: "render" }), null);
  await add("asset", "walk", file({ name: "walk.mp4", origin: "upload", media: "video", mime: "video/mp4", frames: 48, fps: 24 }), null);
  await add("character", "karen", { name: "Karen", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["face"], likeness: "fictional" }, null);
  const data = { sceneId: "kitchen", title: "", camera: "Close", prompt: "", characterIds: ["karen"], params: {}, frames: 96 };
  await add("shot", "s1", { ...data, order: "a0", beatIds: ["b1", "b2"] });
  await add("shot", "s2", { ...data, order: "a1", beatIds: ["b3"] });
  await still("still1", "s1");
  await still("still3", "s2");
});
afterEach(async () => {
  await settled(store);
  store.close();
  localStorage.clear();
});

const MOVE = { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 } };

describe("a shot that was filmed in 3D", () => {
  it("goes to a model that follows clips as that very clip and its stills in their order, each named by its number and its time", async () => {
    expect(modelFor(store, shot("s1"))).toMatchObject({ model: { id: "kling_4_0_flash" }, why: "it follows your shot in 3D" });
    const recipe = await recipeFor(store, shot("s1"));
    expect(recipe.params).toMatchObject({ mode: "reference-to-video", roles: { still1: "image_references", still2: "image_references", face: "image_references", clip: "video_references" } });
    expect(recipe.referenceAssetIds).toEqual(["still1", "still2", "face", "clip"]);
    expect(recipe.prompt).toContain("[0.0 to 2.0 s, as in @image1] Karen turns. Karen says: “Is that my pot?”\n[2.0 to 4.0 s, as in @image2] The lid comes gently apart.");
    expect(recipe.prompt).toContain("Follow @video1 from 0.0 to 4.0 s, which is all of this shot: its camera, its timing");
    expect(recipe.prompt).toContain("@image1 and @image2 are frames of the finished film.");
    expect(recipe.prompt).toContain("@image3 is Karen from the front.");
    // What is said with a first frame isn't true here.
    expect(recipe.prompt).not.toContain("The other picture");
    expect(outboundOf(store, recipe).map(({ role, name }) => `${role} ${name}`)).toEqual(["image_references still1.png", "image_references still2.png", "image_references face.png", "video_references The Window, 3D.mp4"]);
    expect([recipeNow(store, shot("s1")), isRecipeOfNow(store, shot("s1"), recipe)]).toEqual([recipe, true]);
  });

  it("changes nothing that he wrote on the way out, and says what goes out another way", async () => {
    const before = JSON.stringify([...store.list("scene"), ...store.list("beat"), ...store.list("shot")]);
    expect(clipWords(store, shot("s1")).changes).toEqual([{ from: "shatters", to: "comes gently apart" }]);
    await recipeFor(store, shot("s1"));
    await settled(store);
    expect(JSON.stringify([...store.list("scene"), ...store.list("beat"), ...store.list("shot")])).toBe(before);
    expect(store.get("beat", "b2")?.data.action).toBe("The lid shatters");
  });

  it("keeps his own words, and says beside them when it looks like which still", async () => {
    patch("shot", "s1", { prompt: "A slow look at the pot" });
    const { prompt } = await recipeFor(store, shot("s1"));
    expect(prompt).toMatch(/^A slow look at the pot\./);
    expect(prompt).not.toContain("[0.0");
    expect(prompt).toContain("At 0.0 s it looks as in @image1. At 2.0 s it looks as in @image2.");
  });

  it("goes with his own clips after it, each with what it is there for", async () => {
    patch("shot", "s1", { videoReferenceAssetIds: ["walk"] });
    const { referenceAssetIds, prompt } = await recipeFor(store, shot("s1"));
    expect(referenceAssetIds).toEqual(["still1", "still2", "face", "clip", "walk"]);
    expect(prompt).toContain("Follow @video1 from");
    expect(prompt).toContain("@video2 shows how to move.");
  });

  it("goes to Seedance with its first frame too, and to Happy Wan never", async () => {
    patch("shot", "s1", { model: "seedance_2_5" });
    const seedance = await recipeFor(store, shot("s1"));
    expect(seedance.params).toMatchObject({ mode: "omni_reference", roles: { still1: "start_image", still3: "end_image", still2: "image_references", face: "image_references", clip: "video_references" } });
    expect(seedance.prompt).toContain("[0.0 to 2.0 s, as in the first frame]");
    expect(seedance.prompt).toContain("[2.0 to 4.0 s, as in @image1]");
    expect(seedance.prompt).toContain("@image2 is Karen from the front.");
    patch("shot", "s1", { model: "happy_wan" });
    const wan = await recipeFor(store, shot("s1"));
    expect(wan.params).toMatchObject({ mode: "generate", roles: { still1: "image_references", clip: "video_references" } });
    expect(Object.values(wan.params.roles as object)).not.toEqual(expect.arrayContaining([expect.stringMatching(/start|end/)]));
  });

  it("goes as the stills where it starts and ends to a model that follows nothing, and says that the clip stays here", async () => {
    patch("shot", "s1", { model: "kling/v4/image-to-video" });
    const { params, referenceAssetIds, prompt } = await recipeFor(store, shot("s1"));
    expect(params.roles).toEqual({ still1: "start_image_url", still3: "end_image_url" });
    expect(referenceAssetIds).toEqual(["still1", "still3"]);
    expect(prompt).not.toMatch(/@(image|video)/);
    expect(clipsLeftOut(store, shot("s1"))).toEqual(["The Window, 3D.mp4"]);
    // The next shot was drawn from other staging, so this one ends on the last still of its own.
    patch("beat", "b3", { action: "She sits." });
    store.change("Turn it down", (tx) => tx.patch("take", "still3-take", { status: "rejected" }));
    expect((await recipeFor(store, shot("s1"))).params.roles).toEqual({ still1: "start_image_url", still2: "end_image_url" });
    // Nothing comes after the last one.
    patch("shot", "s2", { model: "veo3_1_lite" });
    store.change("Bring it back", (tx) => tx.patch("take", "still3-take", { status: "ready" }));
    expect((await recipeFor(store, shot("s2"))).params.roles).toEqual({ still3: "start_image" });
  });

  it("isn't followed once the clip shows another shot, has something in it that nobody cleared, or he drew a move of his own", () => {
    expect(previsFor(store, shot("s1"))).toBe("clip");
    patch("beat", "b1", { move: MOVE });
    expect(previsFor(store, shot("s1"))).toBeUndefined();
    const { previs } = store.get("scene", "kitchen")!.data;
    patch("scene", "kitchen", { previs: { ...previs, mode: "previs-3d" } });
    expect(previsFor(store, shot("s1"))).toBe("clip");
    patch("asset", "clip", { rights: "unknown" });
    expect(previsFor(store, shot("s1"))).toBeUndefined();
    patch("asset", "clip", { rights: "cleared" });
    patch("scene", "kitchen", { previs: { ...previs, spec: { ...SPEC, shot: { ...SPEC.shot, frames: 60 } } } });
    expect(previsFor(store, shot("s1"))).toBeUndefined();
    const materials = recipeNow(store, { ...shot("s1"), data: { ...shot("s1").data, model: "kling4_0" } });
    expect(materials.referenceAssetIds).not.toContain("clip");
    expect(modelNamed(materials.model)?.name).toBe("Kling 4.0");
  });
});
