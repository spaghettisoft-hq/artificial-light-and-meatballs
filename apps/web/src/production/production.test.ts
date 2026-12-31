import { pressAs } from "../ui/pressing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilm } from "../film";
import { type DataOf, type EditableKind, type Entity, newId, type Recipe } from "../protocol";
import { scenePicture } from "../projects/film-facts";
import type { Store } from "../store";
import { openFilm, PROJECT, type SceneSketch, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { fit, moved, resized } from "./boxes";
import { Booking, leftIn } from "./booking";
import { GOSSIP, gossipAt } from "./gossip";
import { missingFor, modelNamed, models, settingsFor } from "./models/models";
import { composePrompt, isSaidOnCamera, LONG_PROMPT_CHARS, moveWords, promptHead, promptLengthWarning, videoGuardrailFor, withoutRefusals, withoutVideoGuardrail } from "./prompt";
import { materialsOf, peopleIn, promptSource, shotsInOrder, speaksIn, takeInFilm, takesOf, watchable } from "./read";
import { modelFor, recipeFor, recipeKey } from "./recipe";
import { framingsOf } from "./guide";
import { pickTake, rejectTake, suggestShots, toggleCharacter } from "./shots";
import { needsTake, standingOf } from "./standing";

let open: { store: Store; studio: FakeStudio } | undefined;
afterEach(() => open?.store.close());

const KITCHEN: SceneSketch = {
  id: "kitchen",
  action: "A pot boils over",
  beats: [
    { id: "b1", speaker: "Karen", line: "Is that my pot?", action: "She turns" },
    { id: "b2", speaker: "On screen", line: "It was" },
    { id: "b3", speaker: "Gail", line: "Not any more." },
    { id: "b4", speaker: "Narrator", line: "Nobody ate that night." },
  ],
};

async function film(scenes: SceneSketch[] = [KITCHEN]) {
  open = await openFilm(scenes);
  return open;
}

/** Puts something in the studio the way the server would. */
async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<string> {
  if (!open) throw new Error("Open a film first.");
  await open.studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await vi.waitFor(() => expect(open?.store.get(kind, id)).toBeTruthy());
  return id;
}

const recipe: Recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: {}, referenceAssetIds: [] };
const asset = (media: "video" | "image"): DataOf<"asset"> => ({
  sha256: newId(), name: "a", mime: media === "video" ? "video/mp4" : "image/png", bytes: 1, media, rights: "cleared", origin: "generated", silentOnly: false,
  workspace: "studio", tags: [], derived: {}, ...(media === "video" && { frames: 240, fps: 24 }),
});

async function shotWithTakes(count: number) {
  const { store } = await film();
  suggestShots(store, store.list("scene", PROJECT));
  await settled(store);
  const [shot] = shotsInOrder(store, PROJECT);
  if (!shot) throw new Error("No shot was suggested.");
  const takes: string[] = [];
  for (let number = 1; number <= count; number++) {
    const assetId = await add("asset", `file${number}`, asset("video"), null);
    takes.push(await add("take", `take${number}`, { shotId: shot.id, number, assetId, recipe, status: "ready" }));
  }
  const now = () => store.get("shot", shot.id) ?? shot;
  const playing = () => {
    const parts: Entity[] = [...store.list("project"), ...store.list("scene"), ...store.list("beat"), ...store.list("shot"), ...store.list("take"), ...store.list("asset")];
    return buildFilm(parts).shots.find(({ id }) => id === shot.id)?.takeId;
  };
  return { store, shot, takes, now, playing };
}

describe("suggested shots", () => {
  it("cut on a new speaker, and keep signs and narration with the picture under them", async () => {
    const { store } = await film();
    await add("character", "gail", { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const shots = shotsInOrder(store, PROJECT);
    expect(shots.map(({ data }) => data.beatIds)).toEqual([["b1", "b2"], ["b3", "b4"]]);
    expect(shots[1]?.data.characterIds).toEqual(["gail"]);
    expect(shots[1]?.data.camera).toBe("Medium close-up on Gail");
  });

  it("undo in one step", async () => {
    const { store } = await film([KITCHEN, { id: "porch", action: "Rain" }]);
    suggestShots(store, store.list("scene", PROJECT));
    expect(shotsInOrder(store, PROJECT)).toHaveLength(3);
    store.undo();
    expect(shotsInOrder(store, PROJECT)).toHaveLength(0);
  });
});

describe("the prompt", () => {
  it("is written from the board, with every note on who is in it", async () => {
    const { store } = await film();
    const notes = [{ id: "n1", text: "She has a full mustache", author: { type: "owner" as const, name: "Director" }, at: "2026-12-22T00:00:00Z" }];
    await add("character", "karen", { name: "Karen", description: "A neighbour", notes, wardrobe: "an apron", mannerisms: "", referenceAssetIds: [], likeness: "fictional" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const [shot] = shotsInOrder(store, PROJECT);
    if (!shot) throw new Error("No shot.");
    const words = () => composePrompt(promptSource(store, store.get("shot", shot.id) ?? shot));
    expect(words()).toContain("She turns. Karen says: “Is that my pot?”");
    expect(words()).not.toContain("It was");
    // The script may change after the take is made, so the order says what she is asked to say.
    expect((await recipeFor(store, shot)).lines).toMatchObject([{ text: "Is that my pot?" }]);
    expect(words()).toContain("She has a full mustache.");
    // His own words replace the board's, and never the notes.
    store.edit("shot", shot.id, "prompt", "Steam everywhere", "");
    expect(words()).toMatch(/^Steam everywhere\./);
    expect(await recipeFor(store, store.get("shot", shot.id) ?? shot)).not.toHaveProperty("lines");
    expect(words()).toContain("She has a full mustache.");
  });

  it("shows the scene as it is described when it has all of it, and a part of it by what happens there", async () => {
    const { store } = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const id = shotsInOrder(store, PROJECT)[0]?.id ?? "";
    const words = () => composePrompt(promptSource(store, store.get("shot", id) ?? expect.fail("No shot.")));
    expect(words()).toMatch(/^She turns\. Karen says/);
    store.change("Cover it all", (tx) => tx.patch("shot", id, { beatIds: ["b1", "b2", "b3", "b4"] }));
    expect(words()).toMatch(/^A pot boils over\. She turns\. Karen says/);
    store.edit("scene", "kitchen", "action", "A pot stands on the beach", "A pot boils over");
    expect(words()).toMatch(/^A pot stands on the beach\. She turns\./);
  });

  it("has his notes on somebody he cast after the shot was made, and the studio checks them before it is priced", async () => {
    const { store, studio } = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const [, shot] = shotsInOrder(store, PROJECT);
    if (!shot) throw new Error("No shot.");
    const notes = [{ id: "n1", text: "Never lets go of her mug", author: { type: "owner" as const, name: "Director" }, at: "2026-12-22T00:00:00Z" }];
    await add("character", "gail", { name: "Gail", description: "", notes, wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" }, null);
    expect(shot.data.characterIds).toEqual([]);
    expect(composePrompt(promptSource(store, shot))).toContain("Never lets go of her mug.");
    const booking = new Booking(store, PROJECT);
    booking.choose([shot.id]);
    await booking.price();
    // The studio looks for a blocked likeness among the people written on the shot.
    expect(studio.entities.get(shot.id)).toMatchObject({ data: { characterIds: ["gail"] } });
  });

  it("keeps a speaker out of the picture once he took them out, and they are only heard", async () => {
    const { store, studio } = await film();
    const notes = [{ id: "n1", text: "Never lets go of her mug", author: { type: "owner" as const, name: "Director" }, at: "2026-12-22T00:00:00Z" }];
    await add("character", "gail", { name: "Gail", description: "", notes, wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const id = shotsInOrder(store, PROJECT)[1]?.id ?? "";
    const now = () => store.get("shot", id) ?? shotsInOrder(store, PROJECT)[1]!;
    const words = () => composePrompt(promptSource(store, now()));
    expect(words()).toMatch(/Gail says:/);
    toggleCharacter(store, now(), "gail");
    expect(peopleIn(store, now())).toEqual([]);
    expect(speaksIn(store, now())).toBe(false);
    expect(words()).toMatch(/Gail, off camera, says:/);
    expect(words()).not.toContain("Never lets go of her mug.");
    // ALM wrote "Medium close-up on Gail", and she would be in the clip after all.
    expect(words()).not.toContain("close-up");
    // Asking for a price writes down who is in the shot, and that used to put her back.
    const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
    const booking = new Booking(store, PROJECT);
    booking.choose([id]);
    await booking.price();
    expect(quote).toHaveBeenCalledOnce();
    expect(studio.entities.get(id)).toMatchObject({ data: { characterIds: [], leftOutIds: ["gail"] } });
    toggleCharacter(store, now(), "gail");
    expect(peopleIn(store, now()).map(({ id: one }) => one)).toEqual(["gail"]);
    expect(now().data.leftOutIds).toEqual([]);
    expect(now().data.camera).toBe("Medium close-up on Gail");
    // What he wrote himself stays, whoever leaves.
    store.edit("shot", id, "camera", "Close on Gail's empty chair", now().data.camera);
    toggleCharacter(store, now(), "gail");
    expect(now().data.camera).toBe("Close on Gail's empty chair");
  });

  it("writes down who joined a shot, even when somebody else left it", async () => {
    const { store, studio } = await film();
    const person = { description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [] };
    await add("character", "dave", { ...person, name: "Dave", likeness: "fictional" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const [, shot] = shotsInOrder(store, PROJECT);
    if (!shot) throw new Error("No shot.");
    store.change("Put Dave in it", (tx) => tx.patch("shot", shot.id, { characterIds: ["dave"] }));
    store.change("Delete character", (tx) => tx.delete("dave"));
    await settled(store);
    await add("character", "gail", { ...person, name: "Gail", likeness: "blocked" }, null);
    const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
    const booking = new Booking(store, PROJECT);
    booking.choose([shot.id]);
    await booking.price();
    expect(quote).toHaveBeenCalledTimes(1);
    // One left and one joined, so there are as many as before. Gail is the one the studio has to refuse.
    expect(studio.entities.get(shot.id)).toMatchObject({ data: { characterIds: ["gail"] } });
  });

  it("asks for no price while the studio doesn't know who is in the shot", async () => {
    const { store } = await film();
    suggestShots(store, store.list("scene", PROJECT));
    await settled(store);
    const [, shot] = shotsInOrder(store, PROJECT);
    await add("character", "gail", { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "blocked" }, null);
    vi.spyOn(store.api, "send").mockResolvedValue({ kind: "retry" });
    const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
    const booking = new Booking(store, PROJECT);
    booking.choose([shot?.id ?? ""]);
    await booking.price();
    expect(quote).not.toHaveBeenCalled();
    expect(booking.get().trouble).toContain("nothing was sent");
  }, 10_000);

  it("asks nobody to mouth a narrator's line", () => {
    const beat = (speaker?: string) => ({ data: { speaker, line: "Hello" } }) as Parameters<typeof isSaidOnCamera>[0];
    expect(["Karen", "Narrator", "V.O.", "On screen", undefined].map((name) => isSaidOnCamera(beat(name)))).toEqual([true, false, false, false, false]);
  });

  it("puts a drawn move into words", () => {
    const whole = { x: 0, y: 0, w: 1, h: 1 };
    expect(moveWords({ from: whole, to: { x: 0, y: 0.25, w: 0.5, h: 0.5 } })).toBe("Slow push in, drifting left.");
    expect(moveWords({ from: { x: 0, y: 0, w: 0.5, h: 0.5 }, to: { x: 0.5, y: 0, w: 0.5, h: 0.5 } })).toBe("Slow pan right.");
    expect(moveWords({ from: whole, to: whole })).toBe("The camera holds still.");
  });

  it("places refusal notes before cast details and strips them from either position", async () => {
    const { store } = await film();
    const notes = [{ id: "n1", text: "She wears a blue coat", author: { type: "owner" as const, name: "Director" }, at: "2026-12-22T00:00:00Z" }];
    await add("character", "karen", { name: "Karen", description: "A neighbour", notes, wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const shot = shotsInOrder(store, PROJECT)[0] ?? expect.fail("No shot.");
    const before = composePrompt(promptSource(store, shot));
    await add("take", "bad", { shotId: shot.id, number: 1, recipe, status: "rejected", reason: "Six fingers\nExtra hand" });
    const after = composePrompt(promptSource(store, shot));
    expect(after.indexOf("Avoid this: Six fingers Extra hand.")).toBeGreaterThan(-1);
    expect(after.indexOf("Avoid this: Six fingers Extra hand.")).toBeLessThan(after.indexOf("She wears a blue coat."));
    expect(withoutRefusals(after)).toBe(before);
    expect(withoutRefusals(`${before}\n\nAvoid this: Legacy tail note.`)).toBe(before);
  });

  it("adds video audio and text guardrails without fighting the director or filling an empty shot", async () => {
    const { store } = await film([{ id: "alley", action: "Rain falls on brick", beats: [{ id: "b1", line: "", action: "She steps into the puddle" }] }]);
    suggestShots(store, store.list("scene", PROJECT));
    const shot = () => shotsInOrder(store, PROJECT)[0] ?? expect.fail("No shot.");
    expect((await recipeFor(store, shot())).prompt).toContain("Sound effects only — no music, no score, no voices. No subtitles or on-screen text.");
    // Spoken dialogue keeps voices while still suppressing stray background music.
    store.change("Add line", (tx) => tx.patch("beat", "b1", { speaker: "Karen", line: "Watch your step." }));
    expect((await recipeFor(store, shot())).prompt).toContain("No background music or score. No subtitles or on-screen text.");
    // Explicit music or sign in the director's words leaves that guardrail out.
    store.edit("shot", shot().id, "prompt", "A neon sign flashes while a violin plays", "");
    const asked = (await recipeFor(store, shot())).prompt;
    expect(asked).not.toContain("no music");
    expect(asked).not.toContain("No background music");
    expect(asked).not.toContain("on-screen text");
    // Custom prompts keep voices regardless of phrasing or quote style while suppressing stray background music.
    store.edit("shot", shot().id, "prompt", "A woman turns to camera and calls out: ‘Wait for me!’", "");
    expect((await recipeFor(store, shot())).prompt).toContain("No background music or score.");
    expect((await recipeFor(store, shot())).prompt).not.toContain("no voices");
    // Saved generate_audio: false suppresses the audio guardrail.
    store.change("Disable audio", (tx) => tx.patch("shot", shot().id, { model: "kling_o3_flf", params: { generate_audio: false } }));
    expect(videoGuardrailFor(promptSource(store, shot()), false)).toBe("No subtitles or on-screen text.");
    // Empty visual shots stay empty even when scene.sound is set.
    const empty = { ...promptSource(store, shot()), shot: { ...shot(), data: { ...shot().data, prompt: "", camera: "" } }, beats: [], scene: { ...store.get("scene", "alley")!, data: { ...store.get("scene", "alley")!.data, action: "", sound: "Wind" } }, people: [], place: undefined, look: undefined, refused: [] };
    expect(videoGuardrailFor(empty, true)).toBe("");
    // Director-authored Avoid this: and guardrail-like paragraphs inside head are never stripped.
    const head = promptHead({ ...empty, shot: { ...shot(), data: { ...shot().data, prompt: "Start.\n\nAvoid this: pedestrians.\n\nEnd." } } });
    expect(withoutRefusals("Start.\n\nAvoid this: passing cars.\n\nEnd.", head)).toBe("Start.\n\nAvoid this: passing cars.\n\nEnd.");
    expect(withoutRefusals("Start.\n\nAvoid this: passing cars.", "Start.\n\nAvoid this: passing cars.")).toBe("Start.\n\nAvoid this: passing cars.");
    // Refusal notes after head are still stripped even if the rejected take was later brought back.
    expect(withoutRefusals("Start.\n\nAvoid this: Six fingers.\n\nNo background music or score.", "Start.")).toBe("Start.\n\nNo background music or score.");
    expect(withoutVideoGuardrail("A pianist plays piano.\n\nNo background music or score.\n\nHold on her face.", "A pianist plays piano.\n\nHold on her face.")).toBe("A pianist plays piano.\n\nNo background music or score.\n\nHold on her face.");
    expect(withoutVideoGuardrail("Rain on brick.\n\nSound effects only — no music, no score, no voices. No subtitles or on-screen text.", "Rain on brick.")).toBe("Rain on brick.");
  });

  it("warns only when a prompt passes the video model truncation threshold", () => {
    expect(promptLengthWarning("a".repeat(LONG_PROMPT_CHARS))).toBeUndefined();
    expect(promptLengthWarning("a".repeat(LONG_PROMPT_CHARS + 1))).toEqual({ chars: LONG_PROMPT_CHARS + 1, limit: LONG_PROMPT_CHARS });
  });
});

describe("models", () => {
  const start = { start: "still", people: ["face"], places: ["room"] };
  const model = (id: string) => modelNamed(id) ?? expect.fail(`There is no ${id}.`);

  it("gives each model only what it takes, in the mode that takes it", () => {
    const kling = settingsFor(model("kling4_0"), 4.2, "16:9", { ...start, end: "last" });
    expect(kling.params).toMatchObject({ duration: 5, mode: "image-to-video", aspect_ratio: "16:9", roles: { still: "start_image", last: "end_image" } });
    // The first frame may show her from behind, so her picture goes along.
    for (const id of ["kling4_0", "kling_4_0_flash"]) expect(settingsFor(model(id), 4, "16:9", start).params).toMatchObject({ mode: "reference-to-video", roles: { still: "start_image", face: "image_references" } });
    expect(settingsFor(model("kling4_0"), 4, "16:9", start).referenceAssetIds).toEqual(["still", "face"]);
    expect(settingsFor(model("kling4_0"), 4, "16:9", { ...start, people: [] }).params.mode).toBe("image-to-video");
    expect(settingsFor(model("kling4_0"), 4, "16:9", { people: ["face"], places: [] }).params.mode).toBe("reference-to-video");
    expect(settingsFor(model("kling4_0"), 4, "16:9", { people: [], places: [] }).params.mode).toBe("text-to-video");
    expect(settingsFor(model("veo3_1"), 4.2, "16:9", start).params).toMatchObject({ duration: 6, roles: { still: "start_image" } });
    expect(settingsFor(model("seedance_2_5"), 1, "9:16", start).params).toMatchObject({ duration: 4, aspect_ratio: "9:16", mode: "omni_reference" });
  });

  it("names every reference it sends, for every model there is", () => {
    for (const one of models) {
      const { params, referenceAssetIds } = settingsFor(one, 5, "4:5", { ...start, end: "last", voice: "voice" });
      expect(Object.keys((params.roles as object | undefined) ?? {}), one.id).toEqual(referenceAssetIds);
      for (const role of Object.values((params.roles as Record<string, string> | undefined) ?? {})) expect(one.accepts, one.id).toHaveProperty(role);
    }
  });

  it("takes the picture on somebody's sheet, one each, and no photo of a real person or anybody he blocked", async () => {
    const { store, now } = await shotWithTakes(0);
    for (const id of ["photo", "front", "side"]) await add("asset", id, asset("image"), null);
    const person = { description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["photo"] };
    await add("character", "karen", { ...person, name: "Karen", likeness: "fictional", sheet: [{ id: "2", place: "side", assetId: "side", candidateIds: [] }, { id: "1", place: "front", assetId: "front", candidateIds: [] }] }, null);
    await add("character", "dave", { ...person, name: "Dave", likeness: "blocked" }, null);
    await add("asset", "face", { ...asset("image"), photoOfPerson: true }, null);
    await add("character", "gail", { ...person, name: "Gail", likeness: "consented", referenceAssetIds: ["face"] }, null);
    store.change("Put them in", (tx) => tx.patch("shot", now().id, { characterIds: ["karen", "dave", "gail"] }));
    expect(materialsOf(store, now()).people).toEqual(["front"]);
  });

  it("tells a clip what the pictures of the people are for, and only when they go along", async () => {
    const { store, now } = await shotWithTakes(0);
    for (const id of ["drawing", "one", "two"]) await add("asset", id, { ...asset("image"), derived: { proxy: id } }, null);
    const person = { description: "", notes: [], wardrobe: "", mannerisms: "", likeness: "fictional" as const };
    await add("character", "karen", { ...person, name: "Karen", referenceAssetIds: ["one"] }, null);
    await add("character", "gail", { ...person, name: "Gail", referenceAssetIds: ["two"] }, null);
    store.change("Put them in", (tx) => tx.patch("shot", now().id, { characterIds: ["karen", "gail"] }));
    expect((await recipeFor(store, now())).prompt).not.toContain("other pictures");
    store.change("Draw", (tx) => tx.patch("beat", "b1", { frameAssetId: "drawing" }));
    const { prompt, referenceAssetIds } = await recipeFor(store, now());
    expect(referenceAssetIds).toEqual(["drawing", "one", "two"]);
    expect(prompt).toContain("The other pictures are Karen and Gail, in that order, each from the front.");
    expect(prompt).toContain("The first frame decides the clothes, the place and the light. Nobody has the face, hair or clothes of the other.");
    store.change("Out", (tx) => tx.patch("shot", now().id, { characterIds: ["karen"] }));
    expect((await recipeFor(store, now())).prompt).toContain("The other picture is Karen from the front.");
  });

  it("won't offer lips without a voice", () => {
    expect(missingFor(model("intone"), start)).toMatch(/recorded voice/);
    expect(missingFor(model("intone"), { ...start, voice: "v" })).toBeUndefined();
  });

  it("sends the settings saved on a shot, and none that belong to another model", async () => {
    const { store, now } = await shotWithTakes(0);
    const params = { resolution: "720p", duration: 7, roles: { x: "start_image" }, start_image: "/etc/passwd", voice_id: "x" };
    store.change("Plan the shot", (tx) => tx.patch("shot", now().id, { model: "kling4_0", params }));
    const sent = (await recipeFor(store, now())).params;
    expect(sent).toMatchObject({ resolution: "720p", duration: 7, aspect_ratio: "16:9" });
    for (const name of ["roles", "start_image", "voice_id"]) expect(sent).not.toHaveProperty(name);
    // Both models have these settings, and Kling's values are none of Veo's.
    const usual = modelNamed("veo3_1") ?? expect.fail("No Veo.");
    store.change("Another model", (tx) => tx.patch("shot", now().id, { model: usual.id, params: { duration: 15, aspect_ratio: "1:1", mode: "pro" } }));
    const other = (await recipeFor(store, now())).params;
    for (const [name, value] of Object.entries(other)) if (usual.accepts[name]?.options) expect(usual.accepts[name]?.options).toContain(String(value));
    expect(other.aspect_ratio).toBe("16:9");
    store.change("Too long", (tx) => tx.patch("shot", now().id, { model: "kling4_0", params: { duration: 60 } }));
    expect((await recipeFor(store, now())).params.duration).toBe(4);
  });

  it("suggests with a reason, and stops explaining once he chooses", async () => {
    const { store } = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const [shot] = shotsInOrder(store, PROJECT);
    if (!shot) throw new Error("No shot.");
    expect(modelFor(store, shot)).toMatchObject({ model: { id: "kling_4_0_flash" }, why: "it keeps your framing" });
    store.change("Choose", (tx) => tx.patch("shot", shot.id, { model: "seedance_2_5" }));
    expect(modelFor(store, store.get("shot", shot.id) ?? shot).why).toBeUndefined();
  });
});

describe("choosing takes", () => {
  it("plays the newest take as it lands, then the one he picks", async () => {
    const { store, takes, now, playing } = await shotWithTakes(3);
    expect(playing()).toBe(takes[2]);
    const first = store.get("take", takes[0]);
    if (!first) throw new Error("No take.");
    pickTake(store, now(), first);
    expect([playing(), takeInFilm(store, now())?.id]).toEqual([takes[0], takes[0]]);
    store.undo();
    expect(playing()).toBe(takes[2]);
  });

  it("is the scene's picture on the wall, on covers and in lists, before its still", async () => {
    const { store, takes, now } = await shotWithTakes(2);
    const poster = async (id: string, sha: string) => {
      const file = store.get("take", id)?.data.assetId ?? "";
      await open?.studio.write({ label: "Prepared", ops: [{ op: "patch", id: file, baseRev: store.get("asset", file)?.rev ?? 1, patch: { derived: { poster: sha } } }] });
      await vi.waitFor(() => expect(store.get("asset", file)?.data.derived.poster).toBe(sha));
    };
    const scene = now().data.sceneId;
    expect(scenePicture(store, scene)).toBeNull();
    await poster(takes[0] ?? "", "one");
    await poster(takes[1] ?? "", "two");
    expect(scenePicture(store, scene)).toBe("/media/two");
    pickTake(store, now(), store.get("take", takes[0]) ?? expect.fail());
    expect(scenePicture(store, scene)).toBe("/media/one");
  });

  it("is the scene's picture when it is a drawing too, and the first shot's before a later one's", async () => {
    const { store } = await film([{ id: "hall", action: "A long hall" }]);
    const shots = [["s1", "a0", "image"], ["s2", "a1", "video"]] as const;
    for (const [id, order, media] of shots) {
      await add("asset", `${id}-file`, { ...asset(media), derived: { poster: `${id}-poster` } }, null);
      await add("shot", id, { sceneId: "hall", order, beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
      await add("take", `${id}-take`, { shotId: id, number: 1, assetId: `${id}-file`, recipe, status: "ready" });
    }
    expect(scenePicture(store, "hall")).toBe("/media/s1-poster");
  });

  it("takes a rejected pick out of the film, and puts the reason in the next prompt", async () => {
    const { store, takes, now, playing } = await shotWithTakes(2);
    const last = () => store.get("take", takes[1]) ?? expect.fail("No take.");
    pickTake(store, now(), last());
    rejectTake(store, now(), last());
    expect(playing()).toBe(takes[0]);
    store.edit("take", last().id, "reason", "The lid floats", "");
    expect(composePrompt(promptSource(store, now()))).toContain("Avoid this: The lid floats.");
  });

  it("takes his pick in a Ready scene too, and another one after that", async () => {
    const { store, takes, now, playing } = await shotWithTakes(2);
    const [first, second] = takes.map((id) => store.get("take", id) ?? expect.fail("No take."));
    if (!first || !second) throw new Error("No takes.");
    store.change("Ready", (tx) => tx.patch("scene", now().data.sceneId, { status: "approved" }));
    pickTake(store, now(), first);
    expect(playing()).toBe(first.id);
    pickTake(store, now(), second);
    await settled(store);
    expect([playing(), store.notice]).toEqual([second.id, null]);
  });

  it("goes by the critic until he picks", async () => {
    const { store, takes, now, playing } = await shotWithTakes(2);
    await open?.studio.write({ label: "Looked", ops: [{ op: "patch", id: takes[1] ?? "", baseRev: 1, patch: { critic: { why: "Six fingers.", betterTakeId: takes[0] ?? "", isWrong: true } } }] });
    await vi.waitFor(() => expect(playing()).toBe(takes[0]));
    expect(takeInFilm(store, now())?.id).toBe(takes[0]);
    pickTake(store, now(), store.get("take", takes[1]) ?? expect.fail("No take."));
    expect(playing()).toBe(takes[1]);
  });
});

describe("takes that don't fit the usual way", () => {
  it("offers a finished take while its cost is unclear, and leaves the film alone until he picks it", async () => {
    const { store, now, playing } = await shotWithTakes(1);
    await add("asset", "kept", asset("video"), null);
    await add("take", "t9", { shotId: now().id, number: 9, assetId: "kept", recipe, status: "waiting" });
    expect(watchable(takesOf(store, now())).map(({ id }) => id)).toEqual(["take1", "t9"]);
    expect([playing(), takeInFilm(store, now())?.id]).toEqual(["take1", "take1"]);
  });

  it("knows a take from before a change, but not from before a refusal", async () => {
    const { store, now } = await shotWithTakes(0);
    const made = composePrompt(promptSource(store, now()));
    await add("take", "bad", { shotId: now().id, number: 1, recipe, status: "rejected", reason: "Too dark" });
    expect(withoutRefusals(composePrompt(promptSource(store, now())))).toBe(made);
    store.edit("shot", now().id, "camera", "From above", now().data.camera);
    expect(withoutRefusals(composePrompt(promptSource(store, now())))).not.toBe(made);
  });
});

describe("what is going on with a shot", () => {
  it("counts a shot as covered while a take is on its way, and says when nobody knows", async () => {
    const { store, now } = await shotWithTakes(0);
    expect(needsTake(store, now())).toBe(true);
    const paid = { provider: "higgsfield", model: "kling4_0", quoteCenticredits: 1875, reservedCenticredits: 1875 };
    const job = { type: "generate", input: {}, attempt: 1 };
    await add("job", "j1", { ...job, status: "running", progress: { message: "Rendering" }, paid: { ...paid, state: "submitted" } });
    await add("take", "t1", { shotId: now().id, number: 1, jobId: "j1", recipe, status: "waiting" });
    expect(standingOf(store, now())).toMatchObject({ type: "running", message: "Rendering", isQueued: false });
    expect(needsTake(store, now())).toBe(false);
    await add("job", "j2", { ...job, status: "failed", paid: { ...paid, state: "unknown" } });
    await add("take", "t2", { shotId: now().id, number: 2, jobId: "j2", recipe, status: "waiting" });
    expect(standingOf(store, now()).type).toBe("unknown");
  });

  it("still asks what a take cost after he picks it or turns it down", async () => {
    const { store, now } = await shotWithTakes(0);
    const paid = { provider: "higgsfield", model: "kling4_0", quoteCenticredits: 1875, reservedCenticredits: 1875, state: "unknown" as const };
    await add("asset", "kept", asset("video"), null);
    await add("job", "j1", { type: "generate", input: {}, attempt: 1, status: "failed", paid });
    await add("take", "t1", { shotId: now().id, number: 1, jobId: "j1", assetId: "kept", recipe, status: "waiting" });
    const take = () => store.get("take", "t1") ?? expect.fail("No take.");
    pickTake(store, now(), take());
    expect(standingOf(store, now())).toMatchObject({ type: "unknown", job: { id: "j1" } });
    rejectTake(store, now(), take());
    expect(standingOf(store, now())).toMatchObject({ type: "unknown", job: { id: "j1" } });
  });
});

describe("paying", () => {
  const approval = (more: Partial<DataOf<"approval">> = {}): DataOf<"approval"> => ({
    provider: "higgsfield", shotIds: [], capCenticredits: 5000, basis: "", status: "approved", expiresAt: "2099-01-01T00:00:00Z",
    reservedCenticredits: 500, spentCenticredits: 1000, reason: "", ...more,
  });

  it("only counts on credits that nothing else is waiting for", async () => {
    const { store, now } = await shotWithTakes(0);
    await add("approval", "a1", approval({ shotIds: [now().id] }));
    const paid = { provider: "higgsfield", model: "x", approvalId: "a1", quoteCenticredits: 1500, reservedCenticredits: 0, state: "approved" as const };
    await add("job", "waiting", { type: "generate", input: {}, status: "queued", attempt: 1, paid });
    expect(leftIn(store, store.get("approval", "a1") ?? expect.fail())).toBe(2000);
    const booking = new Booking(store, PROJECT);
    expect(booking.roomFor(2000, [now().id])?.id).toBe("a1");
    expect(booking.roomFor(2001, [now().id])).toBeUndefined();
    expect(booking.roomFor(1, [now().id, "another shot"])).toBeUndefined();
  });

  it("uses a standing budget for any shot, and nothing that ran out", async () => {
    const { store } = await film();
    await add("approval", "old", approval({ standing: true, expiresAt: "2020-01-01T00:00:00Z" }), null);
    const booking = new Booking(store, PROJECT);
    expect(booking.roomFor(1, ["any"])).toBeUndefined();
    await add("approval", "standing", approval({ standing: true }), null);
    expect(booking.roomFor(1, ["any"])?.id).toBe("standing");
  });

  it("shows the price of shots he has not seen yet, even when a standing budget covers them", async () => {
    const { store } = await film();
    await add("approval", "standing", approval({ standing: true, capCenticredits: 100_000 }), null);
    suggestShots(store, store.list("scene", PROJECT));
    const spend = vi.spyOn(store.api, "addToApproval").mockResolvedValue([]);
    vi.spyOn(store.api, "quote").mockResolvedValue([]);
    const booking = new Booking(store, PROJECT);
    await booking.showPrice(shotsInOrder(store, PROJECT).map(({ id }) => id));
    expect(booking.get().asking).toBe("price");
    expect(spend).not.toHaveBeenCalled();
  });

  describe("when Splicey presses", () => {
    /** An approval from before that covers everything, and a shot that costs 1875. */
    async function covered() {
      const film = await shotWithTakes(0);
      const { store } = film;
      await add("approval", "standing", approval({ standing: true, capCenticredits: 100_000 }), null);
      vi.spyOn(store.api, "quote").mockImplementation(async ({ id, items }) => {
        await add("job", id, { type: "quote", input: { items }, status: "succeeded", attempt: 1, result: { centicredits: items.map(() => 1875) } });
        return [];
      });
      const spends = { add: vi.spyOn(store.api, "addToApproval").mockResolvedValue([]), decide: vi.spyOn(store.api, "decideApproval").mockResolvedValue([]) };
      vi.spyOn(store.api, "askApproval").mockResolvedValue([]);
      return { ...film, ...spends, booking: new Booking(store, PROJECT) };
    }

    it("spends nothing under an approval from before that the director didn't agree to now, and asks instead", async () => {
      const { booking, now, add: spend } = await covered();
      let done = Promise.resolve();
      pressAs({ limit: 0, words: "Do it." }, () => (done = booking.shoot([now().id])));
      await done;
      expect(spend).not.toHaveBeenCalled();
      expect(booking.get().asking).toBe("price");
      pressAs({ limit: 1875, words: "Yes, 18.75 is fine." }, () => (done = booking.shoot([now().id])));
      await done;
      expect(spend).toHaveBeenCalledTimes(1);
      // With his own finger it is as ever.
      await booking.shoot([now().id]);
      expect(spend).toHaveBeenCalledTimes(2);
    });

    it("approves no more than that, and keeps his words", async () => {
      const { store, booking, now, decide } = await covered();
      await booking.showPrice([now().id]);
      pressAs({ limit: 1875, words: "Yes." }, () => void booking.approve(3750, ""));
      expect(decide).not.toHaveBeenCalled();
      expect(store.notice?.text).toMatch(/hadn’t agreed to that price/);
      pressAs({ limit: 1875, words: "Yes." }, () => void booking.approve(1875, ""));
      await vi.waitFor(() => expect(decide).toHaveBeenCalledWith(expect.any(String), { decision: "approved", capCenticredits: 1875, words: "Yes." }));
      await add("approval", "crew", approval({ status: "requested", shotIds: [now().id], capCenticredits: 5000 }));
      decide.mockClear();
      pressAs({ limit: 1875, words: "Yes." }, () => void booking.decide("crew", "approved"));
      expect(decide).not.toHaveBeenCalled();
      pressAs({ limit: 0, words: "No." }, () => void booking.decide("crew", "declined"));
      await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("crew", { decision: "declined", words: "No." }));
    });

    it("asks what shots cost without touching what the director chose", async () => {
      const { store, booking, now, add: spend } = await covered();
      booking.choose([now().id]);
      expect(await new Booking(store, PROJECT).askPrice([now().id])).toEqual({ price: { provider: "higgsfield", total: 1875, left: undefined } });
      expect([...booking.get().chosen]).toEqual([now().id]);
      expect(spend).not.toHaveBeenCalled();
    });
  });

  describe("while nobody knows whether the last try was charged", () => {
    const paid = { provider: "higgsfield", model: "kling4_0", quoteCenticredits: 1875, reservedCenticredits: 1875 };
    async function unclear() {
      const film = await shotWithTakes(0);
      const { store, now } = film;
      const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
      const spends = [vi.spyOn(store.api, "addToApproval"), vi.spyOn(store.api, "askApproval"), vi.spyOn(store.api, "decideApproval")];
      for (const spend of spends) spend.mockResolvedValue([]);
      const lose = async () => {
        await add("job", "lost", { type: "generate", input: { shotId: now().id }, status: "failed", attempt: 1, paid: { ...paid, state: "unknown" } });
        await add("take", "t1", { shotId: now().id, number: 1, jobId: "lost", recipe, status: "waiting" });
      };
      const spent = () => spends.reduce((sum, { mock }) => sum + mock.calls.length, 0);
      return { ...film, booking: new Booking(store, PROJECT), quote, lose, spent };
    }

    it("sends nothing for that shot, even with an approval that has room", async () => {
      const { booking, now, lose, quote, spent } = await unclear();
      await add("approval", "standing", approval({ standing: true }), null);
      await lose();
      await booking.shoot([now().id]);
      await booking.showPrice([now().id]);
      expect(quote).not.toHaveBeenCalled();
      expect(spent()).toBe(0);
      expect(booking.get().asking).toBeUndefined();
      expect(booking.unclear([now().id], [])).toMatch(/^Nobody knows yet whether the last take of 1A was charged\./);
    });

    it("takes back his yes when it became unclear while he looked at the price", async () => {
      const { booking, now, lose, spent } = await unclear();
      await booking.shoot([now().id]);
      expect(booking.get().asking).toBe("price");
      await lose();
      await booking.approve(5000, "");
      expect(spent()).toBe(0);
    });

    it("doesn't start it through a request from the crew either, and he can still say no", async () => {
      const { booking, store, now, lose, spent } = await unclear();
      await add("approval", "asked", approval({ status: "requested", shotIds: [now().id] }));
      await lose();
      await booking.decide("asked", "approved");
      expect(spent()).toBe(0);
      await booking.decide("asked", "declined");
      expect(store.api.decideApproval).toHaveBeenCalledWith("asked", { decision: "declined" });
    });

    it("lets the rest of a request go on, and the studio leaves out the unclear one", async () => {
      const { booking, store, now, lose } = await unclear();
      await add("shot", "other", { ...now().data, order: "a5" });
      await add("approval", "asked", approval({ status: "requested", shotIds: ["other", now().id] }));
      await lose();
      await booking.decide("asked", "approved");
      expect(store.api.decideApproval).toHaveBeenCalledWith("asked", { decision: "approved" });
    });

    it("holds back a whole choice for one unclear shot, and an old unclear recording for one line", async () => {
      const { booking, store, now, lose, quote } = await unclear();
      await add("shot", "other", { ...now().data, order: "a5" });
      await lose();
      await booking.shoot(["other", now().id]);
      expect(quote).not.toHaveBeenCalled();
      const line = store.list("beat", PROJECT)[0]?.id ?? "";
      await add("job", "said", { type: "generate", input: { beatId: line }, status: "failed", attempt: 1, paid: { ...paid, state: "unknown" } });
      await add("job", "said-again", { type: "generate", input: { beatId: line }, status: "succeeded", attempt: 1, paid: { ...paid, state: "succeeded" } });
      await booking.shoot([], new Map([[line, "voice"]]));
      expect(quote).not.toHaveBeenCalled();
      expect(booking.unclear([], [line])).toContain("the last recording of “");
      await booking.shoot(["other"]);
      expect(quote).toHaveBeenCalledOnce();
    });

    it("goes on once he has settled it", async () => {
      const { booking, store, now, lose, quote } = await unclear();
      await lose();
      await open?.studio.write({ label: "Settle", ops: [{ op: "patch", id: "lost", baseRev: 1, patch: { paid: { ...paid, state: "failed" } } }] });
      await vi.waitFor(() => expect(store.get("job", "lost")?.data.paid?.state).toBe("failed"));
      await booking.shoot([now().id]);
      expect(quote).toHaveBeenCalled();
    });
  });

  it("waits until the studio has a new shot before it asks for a price", async () => {
    const { store, studio } = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const [shot] = shotsInOrder(store, PROJECT);
    const known: boolean[] = [];
    vi.spyOn(store.api, "quote").mockImplementation(async ({ items }) => {
      known.push(...items.map((item) => "shotId" in item && studio.entities.has(item.shotId)));
      return [];
    });
    await new Booking(store, PROJECT).shoot([shot?.id ?? ""]);
    expect(known).toEqual([true]);
  });

  it("prices a line in the voice he chose, and only its own approval covers it", async () => {
    const { store } = await film();
    const booking = new Booking(store, PROJECT);
    const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
    const lines = new Map([["b1", "a-voice"]]);
    await booking.shoot([], lines);
    expect(quote.mock.calls[0]?.[0].items).toMatchObject([{ beatId: "b1", recipe: { prompt: "Is that my pot?", params: { voice_id: "a-voice" } } }]);
    expect(booking.get().asking).toBe("price");
    await add("approval", "for-b1", approval({ beatIds: ["b1"] }));
    expect(booking.roomFor(1, [], lines)?.id).toBe("for-b1");
    expect(booking.roomFor(1, [], new Map([["b3", "a-voice"]]))).toBeUndefined();
  });

  it("asks before it sends, and asks for a new price when a prompt changes", async () => {
    const { store, now } = await shotWithTakes(0);
    const booking = new Booking(store, PROJECT);
    const quote = vi.spyOn(store.api, "quote").mockResolvedValue([]);
    await booking.shoot([now().id]);
    expect(booking.get().asking).toBe("price");
    await booking.price();
    expect(quote).toHaveBeenCalledTimes(1);
    const before = recipeKey(store, now());
    store.edit("shot", now().id, "prompt", "Something else", "");
    expect(recipeKey(store, now())).not.toBe(before);
    await booking.price();
    expect(quote).toHaveBeenCalledTimes(2);
  });

  it("never buys one shot with the price of another that happens to read the same", async () => {
    const { store, now } = await shotWithTakes(0);
    const twin = store.change("Copy", (tx) => tx.create("shot", { id: "twin", projectId: PROJECT, data: { ...now().data } }));
    expect(twin).toBeTruthy();
    await settled(store);
    const booking = new Booking(store, PROJECT);
    vi.spyOn(store.api, "quote").mockResolvedValue([]);
    booking.choose([now().id]);
    await booking.price();
    booking.choose(["twin"]);
    expect((await booking.price())?.shotIds).toEqual(["twin"]);
    expect(booking.get().quote?.shotIds).toEqual(["twin"]);
  });

  it("lets go when a price that was already on its way never gets there", async () => {
    const { store, now } = await shotWithTakes(0);
    await add("approval", "a1", approval({ shotIds: [now().id] }));
    const booking = new Booking(store, PROJECT);
    let fail = (_error: Error): void => undefined;
    vi.spyOn(store.api, "quote").mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
    booking.choose([now().id]);
    const first = booking.price();
    await vi.waitFor(() => expect(store.api.quote).toHaveBeenCalled());
    const shooting = booking.shoot([now().id]);
    fail(new TypeError("offline"));
    await Promise.all([first, shooting]);
    expect(booking.get()).toMatchObject({ busy: false, quote: undefined, trouble: expect.stringContaining("nothing was sent") });
  });

  it("says why when the studio refuses, and starts nothing", async () => {
    const { store, now } = await shotWithTakes(0);
    const booking = new Booking(store, PROJECT);
    vi.spyOn(store.api, "quote").mockRejectedValue(new TypeError("offline"));
    await booking.shoot([now().id]);
    expect(booking.get()).toMatchObject({ quote: undefined, trouble: expect.stringContaining("nothing was sent") });
  });
});

it("keeps a framing inside the picture and in its shape", () => {
  expect(moved({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, 9, -9)).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
  expect(fit({ x: 0, y: 0, w: 0.01, h: 0.01 }).w).toBe(0.25);
  const pulled = resized({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, "nw", 0.1, 0.1);
  expect([pulled.w, pulled.x + pulled.w, pulled.y + pulled.h]).toEqual([0.4, 0.7, 0.7]);
});

it("cuts a move's framings again when the film changes shape", async () => {
  const { store, now } = await shotWithTakes(0);
  await add("asset", "still", { ...asset("image"), derived: { proxy: "p" } }, null);
  const move = { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 }, ease: "smooth" as const };
  store.change("Direct", (tx) => tx.patch("beat", "b1", { frameAssetId: "still", move }));
  const sizes: string[] = [];
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1920);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(1080);
  HTMLImageElement.prototype.decode = () => Promise.resolve();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: () => undefined } as unknown as null);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done) {
    sizes.push(`${this.width}x${this.height}`);
    done(new Blob([sizes.length.toString()], { type: "image/png" }));
  });
  vi.spyOn(store.api, "upload").mockImplementation(() => Promise.resolve(`cut${sizes.length}`));
  await framingsOf(store, now());
  await framingsOf(store, now());
  expect(sizes).toEqual(["1920x1080", "1920x1080"]);
  store.change("Shape", (tx) => tx.patch("project", PROJECT, { aspect: "9:16" }));
  await framingsOf(store, now());
  expect(sizes.slice(2)).toEqual(["1920x3413", "1920x3413"]);
  vi.restoreAllMocks();
});

it("has thirty lines of gossip and doesn't repeat one soon", () => {
  expect(new Set(GOSSIP).size).toBe(30);
  const heard = Array.from({ length: 30 }, (_, index) => gossipAt("take", index * 9_000));
  expect(new Set(heard).size).toBe(30);
});

it("gives a model no recording that says something else by now", async () => {
  const { store } = await film();
  await add("shot", "s", { sceneId: "kitchen", order: "a0", beatIds: ["b1"], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24 });
  const [shot] = shotsInOrder(store, PROJECT);
  if (!shot) throw new Error("There is no shot.");
  const assetId = await add("asset", "voice", { ...asset("video"), media: "audio", mime: "audio/wav" }, null);
  await add("job", "paid", { type: "generate", input: { beatId: "b1", line: "Is that my pot?" }, status: "succeeded", result: { assetId }, attempt: 1 });
  store.change("Place it", (tx) => tx.patch("beat", "b1", { voiceAssetId: assetId }));
  expect(materialsOf(store, shot).voice).toBe(assetId);
  store.edit("beat", "b1", "line", "Whose pot is that?");
  expect(materialsOf(store, shot).voice).toBeUndefined();
});
