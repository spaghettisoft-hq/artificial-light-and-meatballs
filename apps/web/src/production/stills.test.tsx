import type { Wish } from "../cards/note";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import BoardRoom from "../board/BoardRoom";
import { startWork } from "../crew/jobs";
import { redraw } from "../board/Draw";
import { buildFilm } from "../film";
import { scenePicture } from "../projects/film-facts";
import { type DataOf, type EditableKind, newId, type PatchOf } from "../protocol";
import { filmBefore, go, here, projectHref } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, type SceneSketch } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { bookingFor } from "./booking";
import { emptySetWords, placeBehind } from "./place-picture";
import { composePrompt } from "./prompt";
import { materialsOf, promptSource, shotsInOrder } from "./read";
import { pickTake, rejectTake, suggestShots } from "./shots";
import { needsTake } from "./standing";
import { drawnFrom, isForDrawing, isOldDrawing, peopleShown, stillRecipe } from "./drawing";
import { canRedraw, faceless, undrawn, drawingsFor as freeDrawings } from "./stills";

let open: { store: Store; studio: FakeStudio } | undefined;
afterEach(() => {
  localStorage.clear();
  open?.store.close();
  vi.restoreAllMocks();
});

const STEP: SceneSketch = {
  id: "step", title: "Front step", action: "Rain. Karen holds two bags",
  beats: [{ id: "b1", speaker: "Karen", line: "Where’s the key?" }, { id: "b2", speaker: "Dave", line: "Somewhere safe.", action: "He looks proud" }],
};
const CARD: SceneSketch = { id: "end", title: "End card", beats: [{ id: "b3", speaker: "On screen", line: "Nothing to hide." }] };
const GARDEN: SceneSketch = { id: "garden", title: "The garden", action: "A gnome", beats: [{ id: "b4", speaker: "Dave", line: "Two gnomes." }] };

async function film(scenes = [STEP, CARD, GARDEN], project: Partial<DataOf<"project">> = {}): Promise<Store> {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  open = await openFilm(scenes, project);
  return open.store;
}

async function add<K extends EditableKind | "job">(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await open?.studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await vi.waitFor(() => expect(open?.store.get(kind, id)).toBeTruthy());
}

const file = (media: "image" | "video"): DataOf<"asset"> => ({
  sha256: newId(), name: "a", mime: media === "image" ? "image/png" : "video/mp4", bytes: 1, media, rights: "cleared", origin: "generated", silentOnly: false,
  workspace: "studio", tags: [], derived: {}, ...(media === "video" && { frames: 240, fps: 24 }),
});
const person = (name: string, referenceAssetIds: string[] = []): DataOf<"character"> => ({ name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds, likeness: "fictional" });

const firstShot = (store: Store, sceneId: string) => shotsInOrder(store, PROJECT).find(({ data }) => data.sceneId === sceneId) ?? expect.fail("No shot.");

/** The studio draws the first shot of a scene. */
async function drawn(store: Store, sceneId: string, number = 1): Promise<string> {
  const shot = firstShot(store, sceneId);
  const id = `${sceneId}-still${number}`;
  await add("asset", `${id}-file`, file("image"), null);
  await add("take", id, { shotId: shot.id, number, assetId: `${id}-file`, recipe: stillRecipe(store, shot), status: "ready" });
  return id;
}

const playing = (store: Store) =>
  buildFilm([...store.list("project"), ...store.list("scene"), ...store.list("beat"), ...store.list("shot"), ...store.list("take"), ...store.list("asset")]).segments.map(({ sceneId, picture }) => [sceneId, picture.type]);

describe("what a drawing is told", () => {
  it("has what we see and who is in it, and nothing that is said", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const { prompt, params, model } = stillRecipe(store, firstShot(store, "step"), "paid");
    expect([model, params.quality, params.resolution, params.aspect_ratio]).toEqual(["gpt_image_2_6", "low", "1k", "16:9"]);
    // The same words, from a tool without settings or a price.
    expect(stillRecipe(store, firstShot(store, "step"))).toEqual({ provider: "codex", model: "image_generation", prompt, params: { aspect_ratio: "16:9", shows: [{ name: "Karen" }, { name: "Dave" }] }, referenceAssetIds: [] });
    expect(prompt).toContain("Front step. Rain. Karen holds two bags.");
    // It stands in for the whole scene, so everybody in it is in it.
    expect(prompt).toContain("In the picture: Karen, Dave.");
    expect(prompt).not.toContain("close-up on Karen");
    expect(prompt).not.toContain("key");
    // The other shot has him in it, doing something. His photo hasn't come yet.
    const [, dave] = shotsInOrder(store, PROJECT);
    expect(stillRecipe(store, dave ?? expect.fail("No shot.")).prompt).toContain("Dave: He looks proud.");
    expect(prompt).not.toContain("The pictures that come with this");
  });

  it("takes along photos of the cast, and never the last drawing", async () => {
    const store = await film();
    await add("asset", "photo", file("image"), null);
    await add("character", "karen", person("Karen", ["photo"]), null);
    suggestShots(store, store.list("scene", PROJECT));
    await drawn(store, "step");
    const shot = firstShot(store, "step");
    expect(stillRecipe(store, shot, "paid").referenceAssetIds).toEqual(["photo"]);
    expect(stillRecipe(store, shot, "paid").prompt).toContain("show, in order: Karen.");
    // Without it, one scene of three came back as a photograph.
    expect(stillRecipe(store, shot, "paid").prompt).toContain("in the style of those pictures");
    // The clip he shoots later does start from the drawing.
    expect(materialsOf(store, shot).start).toBe("step-still1-file");
  });
});

describe("a free drawing", () => {
  it("isn't old because somebody else drew it", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    await drawn(store, "step");
    const shot = firstShot(store, "step");
    const { data } = store.get("take", "step-still1")!;
    await add("take", "by-gemini", { ...data, number: 2, recipe: { ...data.recipe, provider: "google" } });
    const theirs = store.get("take", "by-gemini")!;
    expect([isForDrawing(theirs.data), isOldDrawing(store, shot, theirs)]).toEqual([true, false]);
  });

  it("takes along who he approved on somebody's sheet, or else who they came as, and his own photo only until there is a drawing", async () => {
    const store = await film();
    for (const [id, origin] of [["uploaded", "upload"], ["still", "import"], ["side", "upload"], ["front", "upload"]] as const) await add("asset", id, { ...file("image"), origin }, null);
    await add("asset", "photo", { ...file("image"), origin: "import", photoOfPerson: true }, null);
    await add("character", "karen", { ...person("Karen", ["uploaded"]), likeness: "parodyPending" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const sent = () => stillRecipe(store, firstShot(store, "step"));
    expect(sent().referenceAssetIds).toEqual(["uploaded"]);
    const change = (patch: PatchOf<"character">) => act(() => void store.change("Fill the sheet", (tx) => tx.patch("character", "karen", patch)));
    change({ referenceAssetIds: ["photo", "uploaded"] });
    expect(sent().referenceAssetIds).toEqual(["photo"]);
    change({ sheet: [{ id: "0", place: "front", assetId: "gone", candidateIds: [] }] });
    expect(sent().referenceAssetIds).toEqual([]);
    change({ sheet: null });
    change({ referenceAssetIds: ["uploaded", "photo", "still"] });
    expect(sent().referenceAssetIds).toEqual(["still"]);
    const place = (id: string, where: "front" | "side", assetId?: string) => ({ id, place: where, candidateIds: [], ...(assetId && { assetId }) });
    change({ sheet: [place("1", "side", "side"), place("2", "front")] });
    expect(sent().referenceAssetIds).toEqual(["side"]);
    change({ sheet: [place("1", "side", "side"), place("2", "front", "front")] });
    expect(sent().referenceAssetIds).toEqual(["front"]);
    expect(sent().prompt).toContain("show, in order: Karen.");
    expect(sent().prompt).toContain("Apart from Karen, everybody in the picture is invented");
  });

  it("starts with the look of the product, or else the film's own, whoever draws", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const shot = firstShot(store, "step");
    const prompts = () => [stillRecipe(store, shot).prompt, stillRecipe(store, shot, "paid").prompt, composePrompt(promptSource(store, shot))];
    for (const prompt of prompts()) expect(prompt).not.toContain("clay");
    act(() => void store.change("Give it a look", (tx) => tx.patch("project", PROJECT, { look: "Everything is clay" })));
    for (const prompt of prompts()) expect(prompt).toMatch(/^Everything is clay\.\n\n/);
    // A look can tell how a split screen is made. That is no reason to draw one.
    const isOne = () => prompts().map((prompt) => prompt.includes("This is one picture of one moment"));
    expect(isOne()).toEqual([true, true, false]);
    const kit = { name: "Al Dente", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", look: "Everything is paper.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
    await add("brand", "kit", kit, null);
    act(() => void store.change("File it", (tx) => tx.patch("project", PROJECT, { brandId: "kit" })));
    for (const prompt of prompts()) expect(prompt).toMatch(/^Everything is paper\.\n\n(?!Everything is clay)/);
  });

  it("shows whoever the scene's own words name, and nobody he took out", async () => {
    const store = await film([{ id: "couch", title: "The couch", action: "Bruno and Dave stare at her", beats: [{ id: "b9", speaker: "Karen", line: "So?" }] }]);
    for (const name of ["Bruno", "Dave", "Bri"]) await add("character", name.toLowerCase(), person(name), null);
    suggestShots(store, store.list("scene", PROJECT));
    const who = () => /In the picture: ([^.]*)\./.exec(stillRecipe(store, firstShot(store, "couch")).prompt)?.[1]?.split(", ").toSorted();
    expect(who()).toEqual(["Bruno", "Dave", "Karen"]);
    act(() => void store.change("Take him out", (tx) => tx.patch("shot", firstShot(store, "couch").id, { leftOutIds: ["dave"] })));
    expect(who()).toEqual(["Bruno", "Karen"]);
  });

  it("shows somebody who is only heard in one shot and seen in another", async () => {
    const store = await film([{ id: "couch", title: "The couch", beats: [{ id: "x1", speaker: "Karen", line: "So?" }, { id: "x2", speaker: "Dave", line: "What?" }] }]);
    await add("character", "dave", person("Dave"), null);
    suggestShots(store, store.list("scene", PROJECT));
    const [first, second] = shotsInOrder(store, PROJECT);
    const who = () => /In the picture: ([^.]*)\./.exec(stillRecipe(store, firstShot(store, "couch")).prompt)?.[1]?.split(", ").toSorted();
    act(() => void store.change("Heard here", (tx) => tx.patch("shot", first!.id, { leftOutIds: ["dave"] })));
    expect(who()).toEqual(["Dave", "Karen"]);
    act(() => void store.change("And there", (tx) => tx.patch("shot", second!.id, { leftOutIds: ["dave"], characterIds: [] })));
    expect(who()).toEqual(["Karen"]);
  });

  it("takes everybody's face from their own picture and never from a drawing, however many they are", async () => {
    const names = ["Ann", "Bo", "Cy", "Di"];
    const scene = (id: string): SceneSketch => ({ id, title: id, action: "They wait", beats: names.map((speaker) => ({ id: `${id}-${speaker}`, speaker, line: "Hm." })) });
    const store = await film([scene("one"), scene("two")]);
    for (const name of names) {
      await add("asset", `${name}-face`, { ...file("image"), origin: "import" }, null);
      await add("character", name, person(name, [`${name}-face`]), null);
    }
    suggestShots(store, store.list("scene", PROJECT));
    const [, second] = freeDrawings(store, PROJECT, [firstShot(store, "one"), firstShot(store, "two")], ["t1", "t2"]);
    expect(second?.recipe.referenceAssetIds.toSorted()).toEqual(names.map((name) => `${name}-face`));
    expect(second?.recipe.params.after).toBeUndefined();
    // However often he changes one, their own pictures go along with it.
    const id = await drawn(store, "one");
    const shot = firstShot(store, "one");
    const [next] = freeDrawings(store, PROJECT, [shot], ["t3"]);
    const { recipe } = drawnFrom(store, shot, store.get("take", id)!, "Closer", next!);
    expect(recipe.params.from).toEqual({ takeId: id, change: "Closer" });
    expect(recipe.referenceAssetIds.toSorted()).toEqual(names.map((name) => `${name}-face`));
  });

  it("finds a name with a dash or an apostrophe in the scene's words", async () => {
    const store = await film([{ id: "couch", title: "The visit", action: "Mary-Jane and Dr. Smith stare at Dani’s baby", beats: [{ id: "y1", speaker: "Karen", line: "So?" }] }]);
    for (const [id, name] of [["mj", "Mary-Jane"], ["smith", "Dr. Smith"], ["baby", "Dani's baby"], ["mary", "Mary Jo"]] as const) await add("character", id, person(name), null);
    suggestShots(store, store.list("scene", PROJECT));
    const { prompt } = stillRecipe(store, firstShot(store, "couch"));
    for (const name of ["Mary-Jane", "Dr. Smith", "Dani's baby"]) expect(prompt).toContain(name);
    expect(prompt).not.toContain("Mary Jo");
  });

  it("doesn't draw somebody whom only the title names", async () => {
    const store = await film([
      { id: "message", title: "Karen records Dave", action: "Karen stands alone at the mailbox", beats: [{ id: "r1", speaker: "Karen", line: "Dave. Call me." }] },
      { id: "his", title: "Karen misses Dave", action: "", beats: [{ id: "r2", speaker: "Karen", line: "He said Tuesday." }] },
    ]);
    for (const name of ["Karen", "Dave"]) await add("character", name.toLowerCase(), person(name), null);
    suggestShots(store, store.list("scene", PROJECT));
    for (const id of ["message", "his"]) {
      const shot = firstShot(store, id);
      expect(peopleShown(store, shot).map(({ data }) => data.name)).toEqual(["Karen"]);
      expect(stillRecipe(store, shot).prompt).toContain("In the picture: Karen.");
    }
  });

  it("remembers who a drawing was asked to show, and not who came into its scene since", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const garden = firstShot(store, "garden");
    const id = await drawn(store, "step");
    const after = () => freeDrawings(store, PROJECT, [garden], ["t9"])[0]?.recipe.params.after;
    expect(after()).toEqual([{ takeId: id, shows: ["Dave"] }]);
    await add("character", "mo", person("Mo"), null);
    act(() => void store.edit("scene", "step", "action", "Mo waves", "Rain. Karen holds two bags"));
    act(() => void store.edit("scene", "garden", "action", "Mo and a gnome", "A gnome"));
    expect(after()).toEqual([{ takeId: id, shows: ["Dave"] }]);
  });

  it("doesn't draw somebody whose chair is all that is left of them", async () => {
    const store = await film();
    await add("character", "gail", person("Gail"), null);
    suggestShots(store, store.list("scene", PROJECT));
    const shows = () => stillRecipe(store, firstShot(store, "garden")).params.shows;
    const say = (action: string) => act(() => void store.edit("scene", "garden", "action", action, store.get("scene", "garden")!.data.action));
    say("Gail’s chair still spins");
    expect(shows()).not.toContainEqual({ id: "gail", name: "Gail" });
    say("Gail’s chair still spins. Gail watches it");
    expect(shows()).toContainEqual({ id: "gail", name: "Gail" });
  });

  it("knows somebody by who they are, when he gave them another name since", async () => {
    const store = await film();
    await add("character", "dave", person("Dave"), null);
    suggestShots(store, store.list("scene", PROJECT));
    const id = await drawn(store, "step");
    act(() => {
      store.edit("character", "dave", "name", "David", "Dave");
      store.edit("scene", "garden", "action", "David kneels", store.get("scene", "garden")!.data.action);
    });
    const after = freeDrawings(store, PROJECT, [firstShot(store, "garden")], ["t9"])[0]?.recipe.params.after;
    expect(after).toEqual([{ takeId: id, shows: expect.arrayContaining(["David"]) }]);
  });

  it("forgets a face or clothes he has described anew since", async () => {
    const store = await film();
    await add("character", "dave", { ...person("Dave"), description: "Forty, bald", wardrobe: "A red coat" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const id = await drawn(store, "step");
    const after = () => freeDrawings(store, PROJECT, [firstShot(store, "garden")], ["t9"])[0]?.recipe.params.after;
    // How he talks says nothing about how he looks.
    act(() => void store.edit("character", "dave", "mannerisms", "Whispers", ""));
    expect(after()).toEqual([{ takeId: id, shows: ["Dave"] }]);
    act(() => void store.edit("character", "dave", "wardrobe", "A green coat", "A red coat"));
    expect(after()).toBeUndefined();
  });

  it("starts over when he wants something changed and somebody in it looks different by now", async () => {
    const store = await film();
    for (const face of ["old", "new"]) await add("asset", face, { ...file("image"), origin: "import" }, null);
    await add("character", "karen", person("Karen", ["old"]), null);
    await add("character", "dave", { ...person("Dave"), wardrobe: "A red coat" }, null);
    suggestShots(store, store.list("scene", PROJECT));
    const shot = firstShot(store, "step");
    const id = await drawn(store, "step");
    const from = () => drawnFrom(store, shot, store.get("take", id)!, "Closer", freeDrawings(store, PROJECT, [shot], ["t9"])[0]!).recipe.params.from;
    const wears = (now: string, was: string) => act(() => void store.edit("character", "dave", "wardrobe", now, was));
    expect(from()).toBeDefined();
    wears("A green coat", "A red coat");
    expect(from()).toBeUndefined();
    wears("A red coat", "A green coat");
    act(() => void store.edit("character", "dave", "mannerisms", "Whispers", ""));
    expect(from()).toBeDefined();
    // Somebody new in the scene has a picture that wasn't there either, and that is no reason.
    await add("asset", "mo-face", { ...file("image"), origin: "import" }, null);
    await add("character", "mo", person("Mo", ["mo-face"]), null);
    act(() => void store.edit("scene", "step", "action", "Mo waves", "Rain. Karen holds two bags"));
    expect(from()).toBeDefined();
    act(() => void store.change("Another picture", (tx) => tx.patch("character", "karen", { referenceAssetIds: ["new"] })));
    expect(from()).toBeUndefined();
  });

  it("says whose picture each one is, and that alone makes no drawing old", async () => {
    const store = await film();
    for (const name of ["karen", "dave"]) {
      await add("asset", `${name}-face`, { ...file("image"), origin: "import" }, null);
      await add("character", name, person(name === "karen" ? "Karen" : "Dave", [`${name}-face`]), null);
    }
    suggestShots(store, store.list("scene", PROJECT));
    const shot = firstShot(store, "step");
    const id = await drawn(store, "step");
    const { params, referenceAssetIds } = stillRecipe(store, shot);
    expect(params.pictures).toEqual(referenceAssetIds.map((ref) => (ref === "karen-face" ? "Karen" : "Dave")));
    const take = store.get("take", id)!;
    const before = { ...take, data: { ...take.data, recipe: { ...take.data.recipe, params: { ...take.data.recipe.params, pictures: undefined } } } };
    expect(isOldDrawing(store, shot, before)).toBe(false);
  });

  it("follows a drawing that is still on its way, also one the studio hasn't heard of", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const [step, garden] = [firstShot(store, "step"), firstShot(store, "garden")];
    const after = () => freeDrawings(store, PROJECT, [garden], ["t9"])[0]?.recipe.params.after;
    open!.studio.isDown = true;
    act(() => void startWork(store, "draw", PROJECT, { shotId: step.id, takeId: "asked", recipe: stillRecipe(store, step) }));
    expect(after()).toEqual([{ takeId: "asked", shows: ["Dave"] }]);
    open!.studio.isDown = false;
    await add("take", "coming", { shotId: step.id, number: 1, recipe: stillRecipe(store, step), status: "waiting" });
    expect(after()).toEqual([{ takeId: "coming", shows: ["Dave"] }]);
  });

  it("keeps the face somebody got in their first drawing", async () => {
    const store = await film([STEP, CARD, GARDEN, { id: "gate", title: "The gate", beats: [{ id: "b5", speaker: "Karen", line: "Dave." }] }, { id: "road", title: "The road", beats: [{ id: "b6", speaker: "Mo", line: "Hi." }] }]);
    suggestShots(store, store.list("scene", PROJECT));
    const shots = ["step", "garden", "gate", "road"].map((id) => firstShot(store, id));
    const after = (drawings: ReturnType<typeof freeDrawings>) => drawings.map(({ recipe }) => recipe.params.after);
    const all = freeDrawings(store, PROJECT, shots, ["t1", "t2", "t3", "t4"]);
    expect(after(all)).toEqual([undefined, [{ takeId: "t1", shows: ["Dave"] }], [{ takeId: "t1", shows: ["Karen"] }], undefined]);
    // What is drawn already counts, but a scene is never drawn after itself.
    const still = await drawn(store, "step");
    expect(after(freeDrawings(store, PROJECT, [shots[2]!], ["t5"]))).toEqual([[{ takeId: still, shows: ["Karen"] }]]);
    expect(after(freeDrawings(store, PROJECT, [shots[0]!], ["t6"]))).toEqual([undefined]);
    // The drawing isn't out of date because of who came along.
    const take = { ...store.get("take", still)!, data: { ...store.get("take", still)!.data, recipe: all[2]!.recipe } };
    expect(isOldDrawing(store, shots[2]!, take)).toBe(false);
  });
});

describe("the product", () => {
  const RADIO = "An app on a phone. Nobody holds a radio.";
  async function withKit(more: Partial<DataOf<"brand">> = { product: RADIO, productAssetIds: ["phone"] }) {
    const store = await film();
    await add("asset", "phone", { ...file("image"), origin: "upload" }, null);
    await add("brand", "kit", { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more }, null);
    act(() => void store.change("File it", (tx) => tx.patch("project", PROJECT, { brandId: "kit" })));
    suggestShots(store, store.list("scene", PROJECT));
    const say = (action: string) => act(() => void store.edit("scene", "step", "action", action, store.get("scene", "step")!.data.action));
    return { store, shot: firstShot(store, "step"), say };
  }

  it("is told and shown when somebody uses it, and not when they only talk about it", async () => {
    const { store, shot, say } = await withKit();
    act(() => void store.edit("beat", "b1", "line", "Send it on Whistle-Stop.", "Where’s the key?"));
    const recipe = () => stillRecipe(store, shot);
    expect(recipe().prompt).not.toContain("radio");
    expect(recipe().referenceAssetIds).toEqual([]);
    say("Karen whispers into Whistle Stop");
    expect(recipe().prompt).toContain("Whistle-Stop is this and nothing else, whatever its name sounds like. An app on a phone. Nobody holds a radio.");
    expect(recipe()).toMatchObject({ referenceAssetIds: ["phone"], params: { product: "Whistle-Stop", roles: { phone: "image_references" } } });
    // Whoever is in the cast comes first, and keeps their number.
    await add("asset", "face", { ...file("image"), origin: "import" }, null);
    await add("character", "karen", person("Karen", ["face"]), null);
    expect(recipe()).toMatchObject({ referenceAssetIds: ["face", "phone"], params: { pictures: ["Karen"], product: "Whistle-Stop" } });
    // A clip hears it too. Its pictures are chosen elsewhere.
    expect(composePrompt(promptSource(store, shot))).toContain("Nobody holds a radio.");
    expect(stillRecipe(store, shot, "paid").referenceAssetIds).toEqual(["face"]);
  });

  it("goes along when he names it on a card, and the picture he drew on stays the one it is made from", async () => {
    const { store, shot, say } = await withKit();
    const id = await drawn(store, "step");
    const asked = (text: string, isHeard = false) => {
      const note: Wish = { marks: [], sentences: [{ text, marks: [], ...(isHeard && { isHeard }) }] };
      return drawnFrom(store, shot, store.get("take", id)!, text, freeDrawings(store, PROJECT, [shot], ["t9"], note)[0]!).recipe;
    };
    for (const words of ["A phone with our app open.", "This has to be Whistle-Stop."]) {
      const recipe = asked(words);
      expect(recipe).toMatchObject({ referenceAssetIds: ["phone"], params: { product: "Whistle-Stop", from: { takeId: id }, note: { sentences: [{ text: words }] } } });
      expect(recipe.prompt).toContain("Nobody holds a radio.");
      // What he said is part of what it was made from, so it isn't old the moment it is there.
      const take = { ...store.get("take", id)!, data: { ...store.get("take", id)!.data, recipe } };
      expect(isOldDrawing(store, shot, take)).toBe(false);
    }
    // About a line, or about nothing of ours.
    for (const recipe of [asked("Say our app louder.", true), asked("His own apple is red.")]) expect([recipe.referenceAssetIds, recipe.params.product]).toEqual([[], undefined]);
    // The crew wrote its name into the scene as well. The marks are still on that picture.
    say("Karen whispers into Whistle-Stop");
    expect(asked("A phone with our app open.").params.from).toBeDefined();
  });

  it("starts over once he has said what it is, so an old radio doesn't come back", async () => {
    const { store, shot, say } = await withKit({});
    say("Karen whispers into Whistle-Stop");
    await add("set", "stage", { name: "Stage", category: "location", description: "Red curtains", notes: "", referenceAssetIds: [] });
    act(() => void store.change("There", (tx) => { tx.patch("scene", "step", { setId: "stage" }); tx.patch("scene", "garden", { setId: "stage" }); }));
    const id = await drawn(store, "step");
    const from = () => drawnFrom(store, shot, store.get("take", id)!, "Closer", freeDrawings(store, PROJECT, [shot], ["t9"])[0]!).recipe.params.from;
    const after = () => freeDrawings(store, PROJECT, [firstShot(store, "garden")], ["t8"])[0]?.recipe.params.after as { place?: string }[] | undefined;
    expect(from()).toBeDefined();
    expect(after()?.some(({ place }) => place === "Stage")).toBe(true);
    act(() => void store.change("Say it", (tx) => tx.patch("brand", "kit", { product: RADIO })));
    const goesAlong = () => after()?.some(({ place }) => place === "Stage") ?? false;
    expect(from()).toBeUndefined();
    expect(goesAlong()).toBe(false);
    expect(isOldDrawing(store, shot, store.get("take", id)!)).toBe(true);
    // Another picture of it is another product in every hand, too.
    act(() => void store.change("Show it", (tx) => tx.patch("brand", "kit", { productAssetIds: ["phone"] })));
    await add("take", "now", { shotId: shot.id, number: 2, assetId: `${id}-file`, recipe: stillRecipe(store, shot), status: "ready" });
    const fromNow = () => drawnFrom(store, shot, store.get("take", "now")!, "Closer", freeDrawings(store, PROJECT, [shot], ["t9"])[0]!).recipe.params.from;
    expect(fromNow()).toBeDefined();
    expect(goesAlong()).toBe(true);
    await add("asset", "newer-phone", { ...file("image"), origin: "upload" }, null);
    act(() => void store.change("Show another", (tx) => tx.patch("brand", "kit", { productAssetIds: ["newer-phone", "phone"] })));
    expect(fromNow()).toBeUndefined();
    expect(goesAlong()).toBe(false);
  });
});

describe("a face on a screen", () => {
  it("goes along as a face there, and not as somebody in the room", async () => {
    const store = await film([{ id: "walk", title: "The walk", action: "Karen watches Dave's face on her phone", beats: [{ id: "w1", speaker: "Dave", line: "Hi.", action: "He grins" }, { id: "w2", speaker: "Karen", line: "Ha." }] }]);
    for (const name of ["Karen", "Dave"]) {
      await add("asset", `${name}-face`, { ...file("image"), origin: "import" }, null);
      await add("character", name, person(name, [`${name}-face`]), null);
    }
    suggestShots(store, store.list("scene", PROJECT));
    const shot = () => firstShot(store, "walk");
    // Drawn before faces on a screen went along, and only heard as far as the cut was concerned.
    act(() => void store.change("Only heard", (tx) => tx.patch("shot", shot().id, { characterIds: ["Karen"], leftOutIds: ["Dave"] })));
    act(() => void store.edit("scene", "walk", "action", "Karen looks up", "Karen watches Dave's face on her phone"));
    expect(stillRecipe(store, shot()).referenceAssetIds).toEqual(["Karen-face"]);
    act(() => void store.edit("scene", "walk", "action", "Karen watches Dave's face on her phone", "Karen looks up"));
    const recipe = stillRecipe(store, shot());
    expect(recipe.referenceAssetIds).toEqual(["Karen-face", "Dave-face"]);
    expect(recipe.params).toMatchObject({ pictures: ["Karen", "Dave (only on the phone's screen)"], shows: [{ id: "Karen", name: "Karen" }], onScreen: ["Dave"] });
    expect(recipe.prompt).toContain("In the picture: Karen. On the phone's screen, not in the room: Dave.");
    expect(recipe.prompt).toContain("Dave, on the phone's screen: He grins.");
    // The clip hears it too, and gets the same face.
    expect(materialsOf(store, shot()).people).toEqual(["Karen-face", "Dave-face"]);
    expect(composePrompt(promptSource(store, shot()))).toContain("Dave, on the phone's screen, says: “Hi.”");
    const id = await drawn(store, "walk");
    expect(isOldDrawing(store, shot(), store.get("take", id)!)).toBe(false);
    // One from before this isn't old because of it.
    const { onScreen: _, pictures: __, ...params } = recipe.params;
    const before = { ...recipe, params: { ...params, pictures: ["Karen"] }, referenceAssetIds: ["Karen-face"], prompt: recipe.prompt.replace("Dave, on the phone's screen: He grins.", "He grins.") };
    await add("take", "before", { shotId: shot().id, number: 2, assetId: `${id}-file`, recipe: before, status: "ready" });
    expect(isOldDrawing(store, shot(), store.get("take", "before")!)).toBe(false);
    // A change to it would keep the stranger on the phone, so then it starts over.
    const change = (takeId: string) => drawnFrom(store, shot(), store.get("take", takeId)!, "Closer", freeDrawings(store, PROJECT, [shot()], ["t9"])[0]!).recipe.params.from;
    expect(change("before")).toBeUndefined();
    expect(change(id)).toBeDefined();
    // Blocked, and written out since: that drawing still has the face in it.
    act(() => void store.change("Not Dave", (tx) => { tx.patch("character", "Dave", { likeness: "blocked" }); tx.patch("beat", "w1", { speaker: "Karen", action: "" }); }));
    act(() => void store.edit("scene", "walk", "action", "Karen looks up", "Karen watches Dave's face on her phone"));
    expect(change(id)).toBeUndefined();
  });
});

describe("close-ups of the look", () => {
  /** A film whose kit has two of them, in a place with nobody's picture. */
  async function withLook() {
    const store = await film();
    for (const id of ["nose", "hand", "eye"]) await add("asset", id, { ...file("image"), origin: "upload" }, null);
    await add("brand", "kit", { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", look: "Wool felt.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] }, null);
    await add("set", "stage", { name: "Stage", category: "location", description: "Red curtains", notes: "", referenceAssetIds: [] });
    act(() => void store.change("There", (tx) => { tx.patch("project", PROJECT, { brandId: "kit" }); tx.patch("scene", "step", { setId: "stage" }); tx.patch("scene", "garden", { setId: "stage" }); }));
    suggestShots(store, store.list("scene", PROJECT));
    const use = (...lookAssetIds: string[]) => act(() => void store.change("Close-ups", (tx) => tx.patch("brand", "kit", { lookAssetIds })));
    return { store, use, recipe: (sceneId: string) => freeDrawings(store, PROJECT, [firstShot(store, sceneId)], ["t9"])[0]!.recipe };
  }

  it("come from somebody ALM knows when the kit has none and somebody has no face yet", async () => {
    const { store, use, recipe } = await withLook();
    const front = (assetId: string) => [{ id: assetId, place: "front" as const, assetId, candidateIds: [] }];
    for (const id of ["gail-front", "karen-front", "karen-paper", "dave-front", "still"]) await add("asset", id, file("image"), null);
    await add("character", "gail", { ...person("Gail"), sheet: front("gail-front") }, null);
    use();
    // She plays in a film of another workspace, and that is made another way.
    await add("project", "other", { ...store.get("project", PROJECT)!.data, brandId: undefined as never, title: "Other" }, null);
    await add("beat", "elsewhere", { ...store.list("beat")[0]!.data, characterId: "gail" }, "other");
    expect(recipe("step").params.known).toBeUndefined();
    act(() => void store.change("Cast", (tx) => tx.patch("brand", "kit", { castIds: ["gail"] })));
    expect(recipe("step")).toMatchObject({ referenceAssetIds: ["gail-front"], params: { look: 1, known: true } });
    use("still");
    expect(recipe("step")).toMatchObject({ referenceAssetIds: ["still"], params: { look: 1 } });
    expect(recipe("step").params.known).toBeUndefined();
    use();
    // Somebody with a face is seen by their own, in the look made for this workspace.
    await add("character", "karen", { ...person("Karen"), sheet: front("karen-front") }, null);
    suggestShots(store, store.list("scene", PROJECT));
    // Dave has none yet.
    expect(recipe("step")).toMatchObject({ referenceAssetIds: ["karen-front", "gail-front"], params: { pictures: ["Karen"], look: 1, known: true } });
    await add("character", "dave", { ...person("Dave"), sheet: front("dave-front") }, null);
    suggestShots(store, store.list("scene", PROJECT));
    expect(recipe("step").referenceAssetIds.toSorted()).toEqual(["dave-front", "karen-front"]);
    act(() => void store.change("Another look", (tx) => tx.patch("character", "karen", { looks: [{ id: "paper", name: "Paper", productId: "kit", sheet: front("karen-paper") }] })));
    expect(recipe("step").referenceAssetIds.toSorted()).toEqual(["dave-front", "karen-paper"]);
  });

  it("go along last with every drawing and every empty set, whoever is in it", async () => {
    const { store, use, recipe } = await withLook();
    expect(recipe("step").params.look).toBeUndefined();
    const before = String(recipe("step").params.empty);
    use("nose", "hand");
    expect(recipe("step")).toMatchObject({ referenceAssetIds: ["nose", "hand"], params: { look: 2, roles: { nose: "image_references", hand: "image_references" } } });
    // A place drawn without them is drawn again.
    expect(recipe("step").params.empty).toBe(`${before}\n\nPictures 1 to 2 that come with this are from this studio's finished films. This place comes from the same workshop. Take only from there what things are made of and how. Nobody and nothing from there is in this picture, and neither is its place or its light.`);
    // So is one with another close-up, though its words are the same.
    const empty = recipe("step").params.empty;
    await add("asset", "room", { ...file("image"), madeFrom: ["nose", "hand"] }, null);
    act(() => void store.change("Drew it", (tx) => tx.patch("set", "stage", { emptyAssetId: "room", emptyFrom: String(empty) })));
    expect(recipe("step").referenceAssetIds).toEqual(["room", "nose", "hand"]);
    use("nose", "eye");
    expect(recipe("step")).toMatchObject({ referenceAssetIds: ["nose", "eye"], params: { empty } });
    use("nose", "hand");
    act(() => void store.change("Not drawn", (tx) => tx.patch("set", "stage", { emptyAssetId: null, emptyFrom: null })));
    // What charges goes by photos of the cast, and its price was asked for those.
    expect(stillRecipe(store, firstShot(store, "step"), "paid").referenceAssetIds).toEqual([]);
    act(() => void store.change("Not this one", (tx) => tx.patch("asset", "nose", { rights: "blocked" })));
    expect(recipe("step")).toMatchObject({ referenceAssetIds: ["hand"], params: { look: 1 } });
  });

  it("stay home when everybody has a face and the place its picture", async () => {
    const { store, use, recipe } = await withLook();
    use("nose");
    const kitchen = () => recipe("step");
    for (const name of ["Dave", "Karen"]) {
      await add("asset", `${name}-face`, { ...file("image"), origin: "import" }, null);
      expect(kitchen().params).toMatchObject({ look: 1 });
      expect(kitchen().params.lookFor).toBeUndefined();
      const known = store.list("character").find(({ data }) => data.name === name);
      if (known) act(() => void store.change("A face", (tx) => tx.patch("character", known.id, { referenceAssetIds: [`${name}-face`] })));
      else await add("character", name, person(name, [`${name}-face`]), null);
    }
    // Only the empty set is drawn with it now.
    expect(kitchen().params).toMatchObject({ look: 1, lookFor: "place" });
    const id = await drawn(store, "step");
    await add("asset", "room", { ...file("image"), madeFrom: ["nose"] }, null);
    act(() => void store.change("Drew it", (tx) => tx.patch("set", "stage", { emptyAssetId: "room", emptyFrom: String(kitchen().params.empty) })));
    expect(kitchen().params.look).toBeUndefined();
    expect(kitchen().referenceAssetIds.toSorted()).toEqual(["Dave-face", "Karen-face", "room"]);
    // One drawn like this isn't old when the kit gets another picture of its look.
    await add("take", "now", { shotId: firstShot(store, "step").id, number: 2, assetId: `${id}-file`, recipe: kitchen(), status: "ready" });
    act(() => void store.change("His own", (tx) => tx.patch("set", "stage", { referenceAssetIds: ["room"] })));
    use("eye");
    expect(isOldDrawing(store, firstShot(store, "step"), store.get("take", "now")!)).toBe(false);
  });

  it("let no drawing from before them bring the old faces back", async () => {
    const { store, use, recipe } = await withLook();
    const id = await drawn(store, "step");
    const shot = firstShot(store, "step");
    const take = () => store.get("take", id)!;
    const change = () => drawnFrom(store, shot, take(), "Closer", freeDrawings(store, PROJECT, [shot], ["t9"])[0]!).recipe.params.from;
    expect(recipe("garden").params.after).toEqual([{ takeId: id, shows: ["Dave"], place: "Stage" }]);
    expect(change()).toBeDefined();
    use("nose");
    expect(recipe("garden").params.after).toBeUndefined();
    expect(change()).toBeUndefined();
    expect(isOldDrawing(store, shot, take())).toBe(true);
    await add("take", "now", { shotId: shot.id, number: 2, assetId: `${id}-file`, recipe: stillRecipe(store, shot), status: "ready" });
    expect(recipe("garden").params.after).toEqual([{ takeId: "now", shows: ["Dave"], place: "Stage" }]);
    use("nose", "eye");
    expect(recipe("garden").params.after).toBeUndefined();
  });
});

describe("a place", () => {
  const set = (name: string, description: string): DataOf<"set"> => ({ name, category: "location", description, notes: "", referenceAssetIds: [] });
  /** Three scenes. The first and the last are in the kitchen, and everybody's looks are on their sheets. */
  async function threeScenes() {
    const store = await film([STEP, GARDEN, { id: "gate", title: "The gate", action: "A cup breaks", beats: [{ id: "b5", speaker: "Mo", line: "Hi." }] }]);
    await add("set", "kitchen", set("Kitchen", "Yellow tiles"));
    await add("set", "yard", set("Yard", "Mud"));
    suggestShots(store, store.list("scene", PROJECT));
    const move = (sceneId: string, setId: string) => act(() => void store.change("Move it", (tx) => tx.patch("scene", sceneId, { setId })));
    move("step", "kitchen");
    move("garden", "yard");
    move("gate", "kitchen");
    const shots = ["step", "garden", "gate"].map((id) => firstShot(store, id));
    const after = (from: readonly number[]) => freeDrawings(store, PROJECT, from.map((at) => shots[at]!), from.map((at) => `t${at + 1}`)).map(({ recipe }) => recipe.params.after);
    return { store, shots, after, move };
  }

  it("is the same in every scene there, from its first drawing on", async () => {
    const { store, shots, after } = await threeScenes();
    expect(stillRecipe(store, shots[2]!).prompt).toContain("Kitchen. Yellow tiles.");
    // The yard follows only a person, and the gate only the kitchen.
    expect(after([0, 1, 2])).toEqual([undefined, [{ takeId: "t1", shows: ["Dave"] }], [{ takeId: "t1", shows: [], place: "Kitchen" }]]);
    // One picture that has both of them goes along once.
    act(() => void store.edit("beat", "b5", "speaker", "Karen", "Mo"));
    expect(after([0, 1, 2])[2]).toEqual([{ takeId: "t1", shows: ["Karen"], place: "Kitchen" }]);
  });

  it("is where it was drawn, also when that scene has moved since, and then that drawing is old", async () => {
    const { store, shots, after, move } = await threeScenes();
    const id = await drawn(store, "step");
    expect(isOldDrawing(store, shots[0]!, store.get("take", id)!)).toBe(false);
    move("step", "yard");
    expect(isOldDrawing(store, shots[0]!, store.get("take", id)!)).toBe(true);
    expect(after([2])).toEqual([[{ takeId: id, shows: [], place: "Kitchen" }]]);
    expect(after([1])).toEqual([[{ takeId: id, shows: ["Dave"] }]]);
  });

  it("takes a new look from what he wrote, and no old drawing brings the old one back", async () => {
    const { store, shots, after } = await threeScenes();
    const old = await drawn(store, "step");
    const gate = await drawn(store, "gate");
    const from = () => drawnFrom(store, shots[2]!, store.get("take", gate)!, "Closer", freeDrawings(store, PROJECT, [shots[2]!], ["t9"])[0]!).recipe.params.from;
    // Another name is not another room.
    act(() => void store.edit("set", "kitchen", "name", "The kitchen", "Kitchen"));
    expect(after([2])).toEqual([[{ takeId: old, shows: [], place: "The kitchen" }]]);
    expect(from()).toBeDefined();
    act(() => void store.edit("set", "kitchen", "description", "Blue tiles", "Yellow tiles"));
    expect(after([2])).toEqual([undefined]);
    expect(from()).toBeUndefined();
    // The next one there is drawn from his words, and the one after it follows that.
    expect(after([2, 0])).toEqual([undefined, [{ takeId: "t3", shows: [], place: "The kitchen" }]]);
    await add("take", "blue", { shotId: shots[2]!.id, number: 2, assetId: `${gate}-file`, recipe: stillRecipe(store, shots[2]!), status: "ready" });
    expect(after([0])).toEqual([[{ takeId: "blue", shows: [], place: "The kitchen" }]]);
  });

  it("is drawn empty before its first scene, and goes along from then on instead of a scene", async () => {
    const { store, shots, move } = await threeScenes();
    const recipes = (from: readonly number[]) => freeDrawings(store, PROJECT, from.map((at) => shots[at]!), from.map((at) => `t${at + 1}`)).map(({ recipe }) => recipe);
    const [first, , third] = recipes([0, 1, 2]);
    // Both say what to draw it from. The one that has nothing to follow draws it.
    expect(first?.params.empty).toMatch(/Nobody is in the picture.*\n\nKitchen\. Yellow tiles\./);
    expect([first?.params.after, third?.params.empty]).toEqual([undefined, first?.params.empty]);
    expect(third?.params.after).toEqual([{ takeId: "t1", shows: [], place: "Kitchen" }]);

    // The worker drew it and then the scene. Its recipe doesn't know, and the drawing isn't old.
    const picture = async (id: string, more: Partial<DataOf<"asset">> = {}) => add("asset", id, { ...file("image"), ...more }, null);
    await picture("empty");
    await picture("scene", { madeFrom: ["empty"] });
    await add("take", "step-1", { shotId: shots[0]!.id, number: 1, assetId: "scene", recipe: first!, status: "ready" });
    act(() => void store.change("Drew it", (tx) => tx.patch("set", "kitchen", { emptyAssetId: "empty", emptyFrom: String(first?.params.empty) })));
    const take = () => store.get("take", "step-1")!;
    expect(isOldDrawing(store, shots[0]!, take())).toBe(false);
    const [later] = recipes([2]);
    expect(later).toMatchObject({ referenceAssetIds: ["empty"], params: { place: "Kitchen", roles: { empty: "image_references" } } });
    expect([later?.params.after, later?.params.empty]).toEqual([undefined, undefined]);
    // Yes to it changes nothing about what was drawn with it.
    act(() => void store.change("Use it", (tx) => tx.patch("set", "kitchen", { referenceAssetIds: ["empty"] })));
    expect(isOldDrawing(store, shots[0]!, take())).toBe(false);
    const from = () => drawnFrom(store, shots[0]!, take(), "Closer", freeDrawings(store, PROJECT, [shots[0]!], ["t9"])[0]!).recipe.params.from;
    expect(from()).toBeDefined();

    // Another picture of it makes everything there old, and nothing brings the old room back.
    await picture("his", { origin: "upload" });
    act(() => void store.change("His own", (tx) => tx.patch("set", "kitchen", { referenceAssetIds: ["his", "empty"] })));
    expect(recipes([2])[0]?.referenceAssetIds).toEqual(["his"]);
    expect(isOldDrawing(store, shots[0]!, take())).toBe(true);
    expect(from()).toBeUndefined();
    // His own counts whatever the words say, and a photo of somebody never goes.
    act(() => void store.edit("set", "kitchen", "description", "Blue tiles", "Yellow tiles"));
    expect(recipes([2])[0]?.referenceAssetIds).toEqual(["his"]);
    act(() => void store.change("A person", (tx) => tx.patch("asset", "his", { photoOfPerson: true })));
    expect(recipes([2])[0]?.referenceAssetIds).toEqual(["empty"]);
    act(() => void store.change("Not this one", (tx) => tx.patch("asset", "empty", { rights: "blocked" })));
    expect(recipes([2])[0]?.referenceAssetIds).toEqual([]);
    act(() => void store.change("Fine again", (tx) => tx.patch("asset", "empty", { rights: "cleared" })));
    act(() => void store.change("Not his", (tx) => tx.patch("set", "kitchen", { referenceAssetIds: [] })));
    // The drawn one was made from yellow tiles.
    expect(recipes([2])[0]?.referenceAssetIds).toEqual([]);
    expect(recipes([2])[0]?.params.empty).toContain("Blue tiles");
    move("gate", "yard");
    expect(recipes([2])[0]?.params.empty).toContain("Mud");
  });

  it("says who sits where in every drawing there, and is never drawn for a film of somebody else’s", async () => {
    const { store, shots } = await threeScenes();
    await add("character", "dave", person("Dave"), null);
    await add("character", "karen", person("Karen"), null);
    act(() => void store.edit("set", "kitchen", "seating", "Karen by the stove, Dave at the door", ""));
    const recipe = (at: number) => freeDrawings(store, PROJECT, [shots[at]!], ["t"])[0]!.recipe;
    expect(recipe(0).prompt).toContain("Who is where, seen from the front, unless the scene says otherwise: Karen by the stove, Dave at the door.");
    // Neither of them is at the gate, and a seat for them would put them there.
    for (const at of [1, 2]) expect(recipe(at).prompt).not.toContain("Who is where");
    act(() => void store.edit("beat", "b5", "speaker", "Karen", "Mo"));
    expect(recipe(2).prompt).toMatch(/unless the scene says otherwise: Karen by the stove\.$/);
    // Words without a name go with the seat before them.
    act(() => void store.edit("set", "kitchen", "seating", "Dave at the door, with his back to us. Karen and Dave share the bench; Karen by the stove, on the stool", "Karen by the stove, Dave at the door"));
    expect(recipe(2).prompt).toMatch(/unless the scene says otherwise: Karen by the stove, on the stool\.$/);
    // Nobody is named who isn't there, in the words about the place neither.
    act(() => void store.edit("set", "kitchen", "description", "Yellow tiles. Dave fell asleep here once. Dave's coat on a hook.", "Yellow tiles"));
    expect(recipe(2).prompt).toContain("Kitchen. Yellow tiles. Dave's coat on a hook.");
    act(() => void store.edit("set", "kitchen", "description", "Yellow tiles", store.get("set", "kitchen")!.data.description));
    // Two in one spot: only who is here, or the other one is drawn beside them.
    act(() => void store.edit("set", "kitchen", "seating", "Dave and then Karen on the near end of the couch, Karen next to Dave at noon", store.get("set", "kitchen")!.data.seating ?? ""));
    expect(recipe(2).prompt).toMatch(/unless the scene says otherwise: Karen on the near end of the couch, Karen at noon\.$/);
    act(() => void store.edit("set", "kitchen", "seating", "Karen by the stove, Dave at the door", store.get("set", "kitchen")!.data.seating ?? ""));
    // The room has a spot for everybody, and nobody in it yet. Who sits in which chair changes nothing about it.
    const empty = () => String(recipe(0).params.empty);
    expect(empty()).toContain("all of them are free, seen from the front: by the stove, at the door. There is no other seat.");
    act(() => void store.edit("set", "kitchen", "seating", "Dave by the stove, Karen at the door", "Karen by the stove, Dave at the door"));
    expect(empty()).toContain("seen from the front: by the stove, at the door.");
    await add("set", "studio", set("Studio", "White walls"), null);
    act(() => void store.change("Move it", (tx) => tx.patch("scene", "step", { setId: "studio" })));
    expect(recipe(0).params.empty).toBeUndefined();
  });

  it("comes with a drawing he only wants changed when the scene has moved, and else is in it already", async () => {
    const { store, shots, move } = await threeScenes();
    await drawn(store, "step");
    await drawn(store, "garden");
    const gate = await drawn(store, "gate");
    const changed = () => drawnFrom(store, shots[2]!, store.get("take", gate)!, "Closer", freeDrawings(store, PROJECT, [shots[2]!], ["t9"])[0]!).recipe.params;
    expect(changed().after).toBeUndefined();
    expect(changed().from).toEqual({ takeId: gate, change: "Closer" });
    move("gate", "yard");
    expect(changed().after).toEqual([{ takeId: "garden-still1", shows: [], place: "Yard" }]);
  });

  it("is drawn from the next best once he blocks the drawing that showed it, and says which one is missing", async () => {
    const { store, shots } = await threeScenes();
    const step = await drawn(store, "step");
    const recipe = (at: number) => freeDrawings(store, PROJECT, [shots[at]!], ["t9"])[0]!.recipe.params;
    const block = (rights: "blocked" | "cleared") => act(() => void store.change("Not this one", (tx) => tx.patch("asset", `${step}-file`, { rights })));
    expect(recipe(2)).toMatchObject({ after: [{ takeId: step, place: "Kitchen" }] });
    expect(recipe(0).over).toBe(step);
    block("blocked");
    // Nobody is in the gate who was on the step, and the empty kitchen is drawn from its words.
    expect(recipe(2)).toMatchObject({ leftOut: ["Front step"], empty: expect.stringContaining("Yellow tiles") });
    expect(recipe(2).after).toBeUndefined();
    // Dave would have come from it too. The studio refuses anything that names it, so his own scene doesn't either.
    expect(recipe(1)).toMatchObject({ leftOut: ["Front step"] });
    expect(recipe(1).after).toBeUndefined();
    expect(recipe(0)).not.toHaveProperty("over");
    expect(recipe(0)).not.toHaveProperty("leftOut");
    const change = () => drawnFrom(store, shots[0]!, store.get("take", step)!, "Closer", freeDrawings(store, PROJECT, [shots[0]!], ["t9"])[0]!).recipe.params;
    expect(change()).toMatchObject({ leftOut: ["Front step"] });
    expect(JSON.stringify(change())).not.toContain(step);

    // Another drawing there is as good, and it was the second choice.
    const gate = await drawn(store, "gate");
    act(() => void store.edit("scene", "garden", "setId", "kitchen", "yard"));
    expect(recipe(1)).toMatchObject({ after: [{ takeId: gate, shows: [], place: "Kitchen" }], leftOut: ["Front step"] });
    // A new one of the scene itself makes up for it.
    const again = await drawn(store, "step", 2);
    expect(recipe(1)).toMatchObject({ after: [{ takeId: again, shows: ["Dave"], place: "Kitchen" }] });
    expect(recipe(1)).not.toHaveProperty("leftOut");
    block("cleared");
    expect(recipe(2)).not.toHaveProperty("leftOut");
  });

  it("follows no drawing that was made from something he blocked, or that shows somebody he blocked", async () => {
    const { store, shots } = await threeScenes();
    await add("character", "dave", person("Dave"), null);
    await add("asset", "photo", file("image"), null);
    await add("asset", "still", { ...file("image"), madeFrom: ["photo"] }, null);
    await add("take", "step-1", { shotId: shots[0]!.id, number: 1, assetId: "still", recipe: stillRecipe(store, shots[0]!), status: "ready" });
    const gate = () => freeDrawings(store, PROJECT, [shots[2]!], ["t9"])[0]!.recipe.params;
    const change = (label: string, kind: "asset" | "character", id: string, patch: object) => act(() => void store.change(label, (tx) => tx.patch(kind, id, patch)));
    expect(gate().after).toBeDefined();
    change("Not that photo", "asset", "photo", { rights: "blocked" });
    expect([gate().after, gate().leftOut]).toEqual([undefined, ["Front step"]]);
    change("Fine", "asset", "photo", { rights: "cleared" });
    expect(gate().after).toBeDefined();
    change("Not him", "character", "dave", { likeness: "blocked" });
    expect([gate().after, gate().leftOut]).toEqual([undefined, ["Front step"]]);
    // Written out of the scene, he is still in the picture.
    act(() => void store.change("He leaves", (tx) => {
      for (const beat of store.list("beat").filter(({ data }) => data.sceneId === "step" && data.speaker === "Dave")) tx.delete(beat.id);
      for (const shot of store.list("shot").filter(({ data }) => data.sceneId === "step")) tx.patch("shot", shot.id, { characterIds: [] });
    }));
    expect(gate().after).toBeUndefined();
  });
});

describe("an old drawing", () => {
  it("is one whose scene, people, place, camera or look changed, and not one that ALM would word another way today", async () => {
    const store = await film();
    await add("character", "dave", person("Dave"), null);
    await add("character", "karen", person("Karen"), null);
    await add("character", "mo", person("Mo"), null);
    await add("brand", "kit", { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", look: "Wool felt.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] }, null);
    await add("set", "stage", { name: "Stage", category: "location", description: "Red curtains", notes: "", referenceAssetIds: [], seating: "Mo at the piano, Karen by the stove, Dave at the door." });
    act(() => void store.change("There", (tx) => { tx.patch("project", PROJECT, { brandId: "kit" }); tx.patch("scene", "step", { setId: "stage" }); }));
    suggestShots(store, store.list("scene", PROJECT));
    const shot = () => firstShot(store, "step");
    act(() => void store.edit("shot", shot().id, "camera", "Close, low", shot().data.camera));
    const { recipe } = freeDrawings(store, PROJECT, [shot()], ["t1"])[0]!;
    // As an earlier release said it, with a seat for everybody and other words around his own.
    const prompt = recipe.prompt.replace("One still frame from a film, as the camera sees it.", "A frame.").replace("says otherwise: Karen", "says otherwise: Mo at the piano, Karen").replace("In the picture:", "Here are");
    expect(prompt).not.toBe(recipe.prompt);
    await add("asset", "file", file("image"), null);
    await add("take", "t1", { shotId: shot().id, number: 1, assetId: "file", recipe: { ...recipe, prompt }, status: "ready" });
    const isOld = () => isOldDrawing(store, shot(), store.get("take", "t1")!);
    expect(isOld()).toBe(false);
    /** Changes something, looks, and takes it back. */
    const after = (change: () => void) => {
      act(change);
      const was = isOld();
      act(() => store.undo());
      expect(isOld()).toBe(false);
      return was;
    };
    const patch = (...[kind, id, fields]: [Parameters<Store["get"]>[0], string, object]) => () => void store.change("Change", (tx) => tx.patch(kind as "scene", id, fields));
    expect(after(patch("scene", "step", { action: "Rain" }))).toBe(true);
    expect(after(() => void store.change("Move it", (tx) => { tx.patch("scene", "step", { setId: null }); tx.patch("shot", shot().id, { setId: null }); }))).toBe(true);
    expect(after(patch("shot", shot().id, { camera: "Close" }))).toBe(true);
    expect(after(patch("character", "karen", { wardrobe: "A red coat" }))).toBe(true);
    expect(after(patch("shot", shot().id, { characterIds: ["mo"] }))).toBe(true);
    expect(after(patch("set", "stage", { description: "Red" }))).toBe(true);
    expect(after(patch("brand", "kit", { look: "Paper." }))).toBe(true);
    // Whoever isn't in it can sit where they like.
    expect(after(patch("set", "stage", { seating: "Mo on the roof, Karen by the stove, Dave at the door." }))).toBe(false);
    expect(after(patch("set", "stage", { seating: "Mo at the piano, Dave by the stove, Karen at the door." }))).toBe(true);
  });

  it("is judged by its scene when it was brought along with its film, and by a face only once he approves one here", async () => {
    const store = await film();
    for (const id of ["still", "front", "other"]) await add("asset", id, { ...file("image"), origin: "import" }, null);
    await add("character", "karen", person("Karen", ["still"]), null);
    suggestShots(store, store.list("scene", PROJECT));
    const shot = () => firstShot(store, "step");
    const recipe = stillRecipe(store, shot());
    await add("asset", "file", file("image"), null);
    // There she had other words and a picture of her own.
    const brought = { ...recipe, prompt: recipe.prompt.replace("\n\nKaren.", "\n\nKaren. A red bob."), params: { ...recipe.params, brought: true }, referenceAssetIds: ["front"] };
    await add("take", "t1", { shotId: shot().id, number: 1, assetId: "file", recipe: brought, status: "ready" });
    const take = () => store.get("take", "t1")!;
    const isOld = () => isOldDrawing(store, shot(), take());
    const from = () => drawnFrom(store, shot(), take(), "Closer", freeDrawings(store, PROJECT, [shot()], ["t9"])[0]!).recipe.params.from;
    expect([isOld(), from()]).toEqual([false, { takeId: "t1", change: "Closer" }]);
    const approve = (assetId: string) => act(() => void store.change("Go", (tx) => tx.patch("character", "karen", { sheet: [{ id: "f", place: "front", candidateIds: [], assetId }] })));
    approve("front");
    expect([isOld(), from()]).toEqual([false, { takeId: "t1", change: "Closer" }]);
    approve("other");
    expect([isOld(), from()]).toEqual([true, undefined]);
    // Unless he had approved that one before the film came.
    await add("take", "t2", { shotId: shot().id, number: 2, assetId: "file", recipe: { ...brought, params: { ...brought.params, knownFaces: ["other"] } }, status: "ready" });
    expect(isOldDrawing(store, shot(), store.get("take", "t2")!)).toBe(false);
    approve("still");
    expect(isOldDrawing(store, shot(), store.get("take", "t2")!)).toBe(true);
    approve("front");
    act(() => void store.edit("scene", "step", "action", "Snow", store.get("scene", "step")!.data.action));
    expect(isOld()).toBe(true);
  });

  it("is no older for having close-ups that its kit doesn't have", async () => {
    const store = await film();
    for (const id of ["nose", "eye"]) await add("asset", id, { ...file("image"), origin: "upload" }, null);
    await add("brand", "kit", { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", look: "Wool felt.", lookAssetIds: ["nose"], claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] }, null);
    act(() => void store.change("There", (tx) => tx.patch("project", PROJECT, { brandId: "kit" })));
    suggestShots(store, store.list("scene", PROJECT));
    const id = await drawn(store, "step");
    const isOld = () => isOldDrawing(store, firstShot(store, "step"), store.get("take", id)!);
    const use = (...lookAssetIds: string[]) => act(() => void store.change("Close-ups", (tx) => tx.patch("brand", "kit", { lookAssetIds })));
    expect(isOld()).toBe(false);
    use();
    expect(isOld()).toBe(false);
    use("eye");
    expect(isOld()).toBe(true);
    // What charges never takes them along.
    const shot = firstShot(store, "step");
    await add("take", "paid", { shotId: shot.id, number: 2, assetId: `${id}-file`, recipe: stillRecipe(store, shot, "paid"), status: "ready" });
    expect(isOldDrawing(store, shot, store.get("take", "paid")!)).toBe(false);
  });

  it("has its place behind it until it is drawn", async () => {
    const store = await film();
    await add("asset", "porch", file("image"), null);
    await add("set", "stage", { name: "Stage", category: "location", description: "Red curtains", notes: "", referenceAssetIds: [], seating: "" });
    act(() => void store.change("There", (tx) => tx.patch("scene", "step", { setId: "stage" })));
    const behind = () => placeBehind(store, store.get("scene", "step")!);
    expect(behind()).toBeUndefined();
    act(() => void store.change("Drawn", (tx) => tx.patch("set", "stage", { emptyAssetId: "porch", emptyFrom: emptySetWords(store, store.get("set", "stage")!) })));
    expect(behind()).toBe(store.get("asset", "porch")!.data.sha256);
    // The words are other ones now, so that isn't the place any more.
    act(() => void store.edit("set", "stage", "description", "Blue curtains", "Red curtains"));
    expect(behind()).toBeUndefined();
  });

  it("is not old because the words about its place name somebody who isn't there", async () => {
    const store = await film();
    await add("character", "mo", person("Mo"), null);
    await add("set", "stage", { name: "Stage", category: "location", description: "Red curtains. Mo built it.", notes: "", referenceAssetIds: [], seating: "" });
    act(() => void store.change("There", (tx) => tx.patch("scene", "step", { setId: "stage" })));
    suggestShots(store, store.list("scene", PROJECT));
    const id = await drawn(store, "step");
    expect(store.get("take", id)?.data.recipe.prompt).not.toContain("Mo");
    expect(isOldDrawing(store, firstShot(store, "step"), store.get("take", id)!)).toBe(false);
    act(() => void store.edit("set", "stage", "description", "Blue curtains. Mo built it.", "Red curtains. Mo built it."));
    expect(isOldDrawing(store, firstShot(store, "step"), store.get("take", id)!)).toBe(true);
  });

  it("leaves this film's extras out of a place of the studio too", async () => {
    const store = await film();
    await add("character", "mo", { ...person("Mo"), stage: "extra" }, null);
    act(() => void store.change("Cast", (tx) => tx.patch("project", PROJECT, { casting: [{ role: "Mo", characterId: "mo" }] })));
    await add("set", "hall", { name: "Hall", category: "location", description: "Red curtains", notes: "", referenceAssetIds: [], seating: "Mo at the piano. Karen and Mo by the bar, Karen by the door and Mo on the stairs" }, null);
    act(() => void store.change("There", (tx) => tx.patch("scene", "step", { setId: "hall" })));
    suggestShots(store, store.list("scene", PROJECT));
    const prompt = () => freeDrawings(store, PROJECT, [firstShot(store, "step")], ["t"])[0]!.recipe.prompt;
    expect(prompt()).not.toMatch(/\bMo\b/);
    expect(prompt()).toContain("Karen by the bar.");
    // Two spots in one part of a sentence are never made into one, and a word that is also a name stays a word.
    expect(prompt()).not.toContain("on the stairs");
    act(() => void store.change("Words", (tx) => { tx.patch("character", "mo", { name: "Host" }); tx.patch("set", "hall", { description: "A wooden host desk. Host sleeps here." }); }));
    expect(prompt()).toContain("A wooden host desk.");
    expect(prompt()).not.toContain("sleeps here");
  });

  it("is not old in a place where he wrote each seat on its own line", async () => {
    const store = await film();
    await add("set", "stage", { name: "Stage", category: "location", description: "Red curtains", notes: "", referenceAssetIds: [], seating: "Karen behind the desk\nDave on the couch" });
    act(() => void store.change("There", (tx) => tx.patch("scene", "step", { setId: "stage" })));
    suggestShots(store, store.list("scene", PROJECT));
    const id = await drawn(store, "step");
    expect(isOldDrawing(store, firstShot(store, "step"), store.get("take", id)!)).toBe(false);
  });
});

describe("a drawn scene", () => {
  it("shows its drawing on every line, until there is footage, and still wants to be shot", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    expect(undrawn(store, PROJECT).map(({ id }) => id)).toEqual(["step", "garden"]);
    await drawn(store, "step");
    expect(undrawn(store, PROJECT).map(({ id }) => id)).toEqual(["garden"]);
    // Two shots, one drawing, and one picture that goes on without a cut.
    expect(playing(store)).toEqual([["step", "still"], ["end", "card"], ["garden", "card"]]);
    expect(scenePicture(store, "step")).toMatch(/^\/media\//);
    const shot = firstShot(store, "step");
    expect(needsTake(store, shot)).toBe(true);
    await add("asset", "clip", file("video"), null);
    await add("take", "shot-take", { shotId: shot.id, number: 2, assetId: "clip", recipe: stillRecipe(store, shot), status: "ready" });
    expect(playing(store).slice(0, 2)).toEqual([["step", "video"], ["step", "still"]]);
  });

  it("holds the drawing he picked over the whole scene, also when a newer one came", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const first = await drawn(store, "step", 1);
    await drawn(store, "step", 2);
    const shown = () => buildFilm([...store.list("project"), ...store.list("scene"), ...store.list("beat"), ...store.list("shot"), ...store.list("take"), ...store.list("asset")])
      .segments.filter(({ sceneId }) => sceneId === "step").map(({ picture }) => ("assetId" in picture ? picture.assetId : picture.type));
    expect(shown()).toEqual(["step-still2-file"]);
    pickTake(store, firstShot(store, "step"), store.get("take", first) ?? expect.fail("No take."));
    expect(shown()).toEqual(["step-still1-file"]);
  });

  it("moves the camera over the drawing as each line says, also on a line of another shot", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    await drawn(store, "step");
    const [near, far] = [{ x: 0.5, y: 0.2, w: 0.4, h: 0.4 }, { x: 0, y: 0, w: 1, h: 1 }];
    const moves = () => buildFilm([...store.list("project"), ...store.list("scene"), ...store.list("beat"), ...store.list("shot"), ...store.list("take"), ...store.list("asset")])
      .segments.filter(({ sceneId }) => sceneId === "step").map(({ picture }) => ("move" in picture ? [picture.move?.from, picture.move?.to] : picture.type));
    // The second line has a shot of its own, and no drawing of its own.
    store.change("Move the camera", (tx) => tx.patch("beat", "b2", { move: { from: near, to: far } }));
    expect(moves()).toHaveLength(2);
    expect(moves()[1]).toEqual([near, far]);
    store.change("Move the camera", (tx) => tx.patch("beat", "b1", { move: { from: far, to: near } }));
    expect(moves()).toEqual([[far, near], [near, far]]);
  });

  it("is not older for what he said about another drawing", async () => {
    const store = await film();
    await add("asset", "photo", file("image"), null);
    await add("character", "karen", person("Karen", ["photo"]), null);
    suggestShots(store, store.list("scene", PROJECT));
    const first = await drawn(store, "step", 1);
    const second = await drawn(store, "step", 2);
    const shot = firstShot(store, "step");
    rejectTake(store, shot, store.get("take", second) ?? expect.fail("No take."));
    store.edit("take", second, "reason", "Too dark", "");
    expect(stillRecipe(store, shot).prompt).toMatch(/Avoid this: Too dark\.$/);
    expect(isOldDrawing(store, shot, store.get("take", first) ?? expect.fail("No take."))).toBe(false);
  });

  it("says when something in it changed since, and not for a new spoken line", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const id = await drawn(store, "step");
    const isOld = () => isOldDrawing(store, firstShot(store, "step"), store.get("take", id) ?? expect.fail("No take."));
    expect(isOld()).toBe(false);
    store.edit("beat", "b1", "line", "Where is it?", "Where’s the key?");
    expect(isOld()).toBe(false);
    store.edit("scene", "step", "action", "Snow", "Rain. Karen holds two bags");
    expect(isOld()).toBe(true);
    store.undo();
    expect(isOld()).toBe(false);
    await add("asset", "photo", file("image"), null);
    await add("character", "karen", person("Karen", ["photo"]), null);
    expect(isOld()).toBe(true);
  });
});

describe("what can be drawn", () => {
  it("is nothing in a talk, and no approved scene", async () => {
    const talk = await film([STEP], { type: "presentation" });
    expect([undrawn(talk, PROJECT), canRedraw(talk, talk.list("scene", PROJECT)[0]!)]).toEqual([[], false]);
    talk.close();
    expect(undrawn(await film([{ ...STEP, status: "approved" }]), PROJECT)).toEqual([]);
  });

  it("leaves out a scene whose last charge is unclear, and one that is on its way", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const paid = { provider: "higgsfield", model: "gpt_image_2_6", quoteCenticredits: 75, reservedCenticredits: 75 };
    const job = { type: "generate", input: {}, attempt: 1 };
    const { recipe } = { recipe: stillRecipe(store, firstShot(store, "step")) };
    await add("job", "j1", { ...job, status: "failed", paid: { ...paid, state: "unknown" } });
    await add("take", "t1", { shotId: firstShot(store, "step").id, number: 1, jobId: "j1", recipe, status: "waiting" });
    await add("job", "j2", { ...job, status: "running", paid: { ...paid, state: "submitted" } });
    await add("take", "t2", { shotId: firstShot(store, "garden").id, number: 1, jobId: "j2", recipe, status: "waiting" });
    expect(undrawn(store, PROJECT)).toEqual([]);
  });

  it("knows who has no picture, in the cast or not", async () => {
    const store = await film();
    await add("asset", "photo", file("image"), null);
    await add("character", "karen", person("Karen", ["photo"]), null);
    suggestShots(store, store.list("scene", PROJECT));
    expect(faceless(store, shotsInOrder(store, PROJECT))).toEqual([{ name: "Dave" }]);
    await add("character", "dave", person("Dave"), null);
    expect(faceless(store, shotsInOrder(store, PROJECT))).toEqual([{ id: "dave", name: "Dave" }]);
  });
});

describe("on the wall", () => {
  const show = (store: Store) => {
    go(projectHref(PROJECT, {}, "rough-cut"));
    return render(<StoreProvider store={store}><BoardRoom projectId={PROJECT} /></StoreProvider>);
  };
  const priced = () => vi.spyOn(open!.store.api, "quote").mockImplementation(async ({ id, items }) => {
    await add("job", id, { type: "quote", input: { items }, status: "succeeded", attempt: 1, result: { centicredits: items.map(() => 75) } });
    return [];
  });

  /** With credits, for all of them at once. */
  const drawPaid = async (store: Store) => {
    await screen.findByRole("button", { name: "Draw all 2" });
    const scenes = undrawn(store, PROJECT);
    act(() => {
      suggestShots(store, scenes);
      void bookingFor(store, PROJECT).showPrice(scenes.map(({ id }) => firstShot(store, id).id), { stills: true });
    });
  };
  const jobs = () => [...open!.studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === "draw" ? [one] : []));

  it("draws all of them with one press, asks for no money, and never draws one twice", async () => {
    const store = await film();
    const spends = [priced(), vi.spyOn(store.api, "askApproval"), vi.spyOn(store.api, "addToApproval")];
    show(store);
    await userEvent.click(await screen.findByRole("button", { name: "Draw all 2" }));
    // Before the studio has said a word, there is nothing left to press.
    expect(screen.queryByRole("button", { name: /^Draw/ })).toBeNull();
    expect(screen.getByText("Drawing 1 and 2 of 2")).toBeTruthy();
    await waitFor(() => expect(jobs()).toHaveLength(2));
    expect(jobs().map(({ data }) => data.input.shotId)).toEqual(["step", "garden"].map((id) => firstShot(store, id).id));
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const spend of spends) expect(spend).not.toHaveBeenCalled();
  });

  it("draws as many at a time as he set", async () => {
    const store = await film();
    store.settings.change({ drawingsAtOnce: 1 });
    show(store);
    await userEvent.click(await screen.findByRole("button", { name: "Draw all 2" }));
    expect(screen.getByText("Drawing 1 of 2")).toBeTruthy();
    await waitFor(() => expect(jobs()).toHaveLength(1));
    // The next one is for the first to start.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(jobs()).toHaveLength(1);
  });

  it("asks once for all of them, even with a budget that covers it, and buys nothing without his yes", async () => {
    const store = await film();
    const quote = priced();
    const spends = [vi.spyOn(store.api, "askApproval").mockResolvedValue([]), vi.spyOn(store.api, "addToApproval").mockResolvedValue([]), vi.spyOn(store.api, "decideApproval").mockResolvedValue([])];
    vi.spyOn(bookingFor(store, PROJECT), "approvals").mockReturnValue([{} as never]);
    show(store);
    await drawPaid(store);
    expect(await screen.findByRole("heading", { name: "Draw 2 scenes" })).toBeTruthy();
    await screen.findByRole("button", { name: "Approve 1.5 credits" });
    expect(quote.mock.calls[0]?.[0].items.map((item) => item.recipe.model)).toEqual(["gpt_image_2_6", "gpt_image_2_6"]);
    for (const spend of spends) expect(spend).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // Production offers what is still chosen, and this isn't for there.
    expect(bookingFor(store, PROJECT).get()).toMatchObject({ stills: false, asking: undefined });
    expect(bookingFor(store, PROJECT).get().chosen.size).toBe(0);
  });

  it("goes to the cast for a picture and comes back to a new price", async () => {
    const store = await film();
    const quote = priced();
    const { unmount } = show(store);
    await drawPaid(store);
    await screen.findByText(/There are no pictures of .*Dave.* yet/);
    await screen.findByRole("button", { name: /^Approve 1.5/ });
    await userEvent.click(screen.getByRole("button", { name: "Add a picture of Dave" }));
    expect(here()).toMatchObject({ kind: "page", page: "cast" });
    expect(filmBefore()).toMatchObject({ id: PROJECT, room: "rough-cut" });
    unmount();
    const dave = store.list("character").find(({ data }) => data.name === "Dave") ?? expect.fail("Dave isn't cast.");
    await add("asset", "photo", file("image"), null);
    act(() => void store.change("Add a picture", (tx) => tx.patch("character", dave.id, { referenceAssetIds: ["photo"] })));
    show(store);
    await screen.findByText(/There is no picture of Karen yet/);
    // He is in both scenes.
    await waitFor(() => expect(quote.mock.lastCall?.[0].items.map(({ recipe }) => recipe.referenceAssetIds)).toEqual([["photo"], ["photo"]]));
  });

  it("sets a title card as the film does", async () => {
    const { container } = show(await film());
    await screen.findByRole("button", { name: "Draw all 2" });
    expect(container.querySelector('[data-frame="end"] .alm-card-title h1')?.textContent).toBe("Nothing to hide.");
  });

  it("draws words on a thing we see, once a shot says how we see it", async () => {
    const store = await film();
    const ids = () => undrawn(store, PROJECT).map(({ id }) => id);
    expect(ids()).not.toContain("end");
    const id = newId();
    const beatIds = store.list("beat").filter(({ data }) => data.sceneId === "end").map((beat) => beat.id);
    await add("shot", id, { sceneId: "end", order: "a0", beatIds, title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
    expect(ids()).not.toContain("end");
    store.edit("shot", id, "camera", "Close on the phone in her hand", "");
    expect(ids()).toContain("end");
    const { container } = show(store);
    await screen.findByRole("button", { name: "Draw all 3" });
    expect(container.querySelector('[data-frame="end"] .alm-card-title')).toBeNull();
  });

  it("offers a new drawing once the scene has changed, and never makes one by itself", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    await drawn(store, "step");
    const quote = priced();
    show(store);
    await screen.findByRole("button", { name: "Draw it" });
    expect(screen.queryByText("Drawn before you changed this scene.")).toBeNull();
    act(() => void store.edit("scene", "step", "action", "Snow", "Rain. Karen holds two bags"));
    await screen.findByText("Drawn before you changed this scene.");
    expect(quote).not.toHaveBeenCalled();
    expect(jobs()).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Draw it again" }));
    await waitFor(() => expect(jobs()).toHaveLength(1));
    expect(quote).not.toHaveBeenCalled();
  });

  it("says which picture it was drawn without", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    await add("asset", "image", file("image"), null);
    const shot = firstShot(store, "garden");
    const recipe = stillRecipe(store, shot);
    await add("take", "t1", { shotId: shot.id, number: 1, assetId: "image", recipe: { ...recipe, params: { ...recipe.params, leftOut: ["Front step"] } }, status: "ready" });
    show(store);
    await screen.findByText("Drawn without the picture of “Front step”, which is blocked");
    act(() => void store.edit("scene", "garden", "action", "Snow", store.get("scene", "garden")!.data.action));
    // One line at a time. The new drawing says for itself what it goes without.
    await screen.findByText("Drawn before you changed this scene.");
    expect(screen.queryByText(/^Drawn without/)).toBeNull();
  });

  it("offers no second drawing while the first one is on its way", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    await drawn(store, "step");
    store.edit("scene", "step", "action", "Snow", "Rain. Karen holds two bags");
    const shot = firstShot(store, "step");
    const paid = { provider: "higgsfield", model: "gpt_image_2_6", quoteCenticredits: 75, reservedCenticredits: 75, state: "submitted" as const };
    await add("job", "j1", { type: "generate", input: {}, attempt: 1, status: "running", paid });
    await add("take", "coming", { shotId: shot.id, number: 2, jobId: "j1", recipe: stillRecipe(store, shot), status: "waiting" });
    const { container } = show(store);
    // The old one stays up, and the card says that another is coming.
    await waitFor(() => expect(container.querySelector('[data-frame="step"] .frame-news')?.textContent).toBe("Drawing"));
    expect(container.querySelector('[data-frame="step"] img')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Draw it again" })).toBeNull();
    const quote = priced();
    redraw(store, store.get("scene", "step") ?? expect.fail("No scene."));
    expect(bookingFor(store, PROJECT).get().asking).toBeUndefined();
    expect(quote).not.toHaveBeenCalled();
  });

  it("takes back his yes when the same drawing was ordered somewhere else while he looked at the price", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    priced();
    const ask = vi.spyOn(store.api, "askApproval").mockResolvedValue([]);
    const booking = bookingFor(store, PROJECT);
    const shot = firstShot(store, "step");
    await booking.showPrice([shot.id], { stills: true });
    await add("job", "j1", { type: "generate", input: {}, attempt: 1, status: "queued" });
    await add("take", "coming", { shotId: shot.id, number: 1, jobId: "j1", recipe: stillRecipe(store, shot), status: "waiting" });
    await booking.approve(75, "");
    expect(ask).not.toHaveBeenCalled();
    expect(booking.get()).toMatchObject({ asking: undefined, stills: false });
  });

  it("says nothing about drawing while a clip is being shot", async () => {
    const store = await film();
    suggestShots(store, store.list("scene", PROJECT));
    const shot = firstShot(store, "step");
    await add("job", "j1", { type: "generate", input: {}, attempt: 1, status: "running" });
    await add("take", "clip-coming", { shotId: shot.id, number: 1, jobId: "j1", recipe: { ...stillRecipe(store, shot, "paid"), model: "kling4_0", params: {} }, status: "waiting" });
    const { container } = show(store);
    await screen.findByRole("button", { name: "Draw it" });
    expect(container.querySelector(".frame-news")).toBeNull();
  });
});
