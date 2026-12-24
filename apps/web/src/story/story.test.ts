import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilm, clicksOf, filmFromCut } from "../film";
import { type DataOf, newId } from "../protocol";
import { judgeScene } from "../review/actions";
import type { Store } from "../store";
import { openFilm, PROJECT, type SceneSketch, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { sayInstead, setReason, waysToSay } from "./alternates";
import { addBeat, mergeBeats, moveBeat, removeBeat, setClick, splitBeat } from "./beats";
import { approvedAt, driftOf } from "./drift";
import { putBack, sceneHistory } from "./history";
import { parseLength } from "./length";
import { parseScript } from "./parse";
import { insertScript } from "./paste";
import { beatsOf, scenesOf, shotLetter, shotsOf, timesOf } from "./read";
import { findInScript, replaceMatches } from "./replace";
import { deleteScenes, duplicateScenes, mergeScenes, moveScene, setStatus, splitScene } from "./scenes";
import { addShot, toggleBeat } from "./shots";
import { completeSpeaker, speakersOf, typedSpeaker } from "./speakers";

let store: Store;
let studio: FakeStudio;

const open = async (scenes: readonly SceneSketch[]) => {
  ({ store, studio } = await openFilm(scenes));
};

afterEach(() => store?.close());

const FILM: SceneSketch[] = [
  { id: "s1", title: "The boardroom", action: "Hold on the faces.", sound: "Ringtone", beats: [
    { id: "b1", line: "Bruno finally has a minute." },
    { id: "b2", speaker: "Percy", line: "So, if you look at our projections" },
  ] },
  { id: "s2", title: "The callback", action: "Coffee on the porch.", beats: [{ id: "b3", speaker: "Captain", line: "Prepare for takeoff." }] },
  { id: "s3", title: "The tree", beats: [{ id: "b4", line: "You rode your bike into it." }] },
];

/** The film as a reader sees it, top to bottom. */
const script = () =>
  scenesOf(store, PROJECT).map((scene) => [
    scene.data.title,
    ...beatsOf(store, scene).map(({ data }) => (data.speaker ? `${data.speaker}: ${data.line}` : data.line)),
  ]);

/** Every word anywhere in the film, sorted. */
const words = () => {
  const texts = scenesOf(store, PROJECT).flatMap((scene) => [
    scene.data.title, scene.data.action, scene.data.sound,
    ...beatsOf(store, scene).flatMap(({ data }) => [data.line, data.action]),
  ]);
  return wordsOf(texts.join(" "));
};
const wordsOf = (text: string) => (text.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.toLowerCase()).sort();

describe("lines", () => {
  it("splits at the caret and joins again without losing a word or a frame", async () => {
    await open([{ id: "s1", beats: [{ id: "b1", speaker: "Gail", line: "Do you know where your friends are?", advance: { type: "frames", frames: 96 } }] }]);
    const caret = splitBeat(store, "b1", 12);
    expect(script()).toEqual([["", "Gail: Do you know", "Gail: where your friends are?"]]);
    expect(timesOf(store, PROJECT).total).toBe(96);
    const back = mergeBeats(store, "b1", caret?.id ?? "");
    expect(back).toEqual({ id: "b1", field: "line", at: 12 });
    expect(script()).toEqual([["", "Gail: Do you know where your friends are?"]]);
    expect(timesOf(store, PROJECT).total).toBe(96);
  });

  it("keeps a timed silence when it joins the line above", async () => {
    await open([{ id: "s1", beats: [
      { id: "b1", line: "One", advance: { type: "frames", frames: 24 } },
      { id: "b2", gapFrames: 48, advance: { type: "frames", frames: 72 } },
    ] }]);
    mergeBeats(store, "b1", "b2");
    expect(script()).toEqual([["", "One"]]);
    expect(timesOf(store, PROJECT).total).toBe(144);
  });

  it("keeps shots and notes on the words they were about", async () => {
    await open(FILM);
    const scene = store.get("scene", "s1");
    const shot = scene && addShot(store, scene);
    const split = splitBeat(store, "b1", 5);
    expect(store.get("shot", shot)?.data.beatIds).toEqual(["b1", split?.id, "b2"]);
    mergeBeats(store, "b1", split?.id ?? "");
    expect(store.get("shot", shot)?.data.beatIds).toEqual(["b1", "b2"]);
  });

  it("takes a shot of one line along to the next scene", async () => {
    await open(FILM);
    const scene = store.get("scene", "s1");
    const shot = scene && addShot(store, scene);
    const covered = store.get("shot", shot);
    if (covered) toggleBeat(store, covered, "b1");
    moveBeat(store, "b2", 1);
    expect(store.get("shot", shot)?.data).toMatchObject({ sceneId: "s2", beatIds: ["b2"] });
  });

  it("moves across the edge of a scene, but never into an approved one", async () => {
    await open(FILM);
    moveBeat(store, "b2", 1);
    expect(script().slice(0, 2)).toEqual([
      ["The boardroom", "Bruno finally has a minute."],
      ["The callback", "Percy: So, if you look at our projections", "Captain: Prepare for takeoff."],
    ]);
    setStatus(store, ["s3"], "approved");
    expect(moveBeat(store, "b3", 1)).toBe(false);
  });
});

describe("scenes", () => {
  it("splits at a line and joins again to the same film", async () => {
    await open(FILM);
    const before = script();
    const frames = timesOf(store, PROJECT).total;
    const made = splitScene(store, "s1", 1);
    expect(script().slice(0, 2)).toEqual([["The boardroom", "Bruno finally has a minute."], ["", "Percy: So, if you look at our projections"]]);
    expect(timesOf(store, PROJECT).total).toBe(frames);
    mergeScenes(store, "s1", made?.sceneId ?? "");
    expect(script()).toEqual(before);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("joins two titled scenes and keeps every word and picture", async () => {
    await open(FILM);
    const old = words();
    mergeScenes(store, "s1", "s2");
    expect(store.get("scene", "s1")?.data).toMatchObject({ title: "The boardroom / The callback", action: "Hold on the faces.\nCoffee on the porch." });
    expect(words()).toEqual(old);
    store.undo();
    expect(script()).toHaveLength(3);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("shares an imported range between both halves", async () => {
    await open([{ id: "s1", source: { cutId: "c", start: 100, end: 160 }, beats: [
      { id: "b1", line: "One", advance: { type: "frames", frames: 24 } },
      { id: "b2", line: "Two", advance: { type: "frames", frames: 36 } },
    ] }]);
    const made = splitScene(store, "s1", 1);
    expect(store.get("scene", "s1")?.data.source).toEqual({ cutId: "c", start: 100, end: 124 });
    expect(store.get("scene", made?.sceneId)?.data.source).toEqual({ cutId: "c", start: 124, end: 160 });
    mergeScenes(store, "s1", made?.sceneId ?? "");
    expect(store.get("scene", "s1")?.data.source).toEqual({ cutId: "c", start: 100, end: 160 });
  });

  it("never makes an empty range when it splits at the edge of an imported scene", async () => {
    const source = { cutId: "c", start: 100, end: 124 };
    await open([{ id: "s1", source, beats: [{ id: "b1", line: "One", advance: { type: "frames", frames: 24 } }] }]);
    const top = splitScene(store, "s1", 0);
    expect(store.get("scene", "s1")?.data.source).toBeUndefined();
    expect(store.get("scene", top?.sceneId)?.data.source).toEqual(source);
    mergeScenes(store, "s1", top?.sceneId ?? "");
    expect(store.get("scene", "s1")?.data.source).toEqual(source);
    const end = splitScene(store, "s1", 1);
    expect(store.get("scene", "s1")?.data.source).toEqual(source);
    expect(store.get("scene", end?.sceneId)?.data.source).toBeUndefined();
  });

  it("gives each half its own shot, and no take that would start in the wrong place", async () => {
    await open(FILM);
    const scene = store.get("scene", "s1");
    const shot = scene && addShot(store, scene);
    if (shot) store.change("Pick", (tx) => tx.patch("shot", shot, { camera: "Close", pickedTakeId: "t1" }));
    const made = splitScene(store, "s1", 1);
    const next = store.get("scene", made?.sceneId);
    expect(store.get("shot", shot)?.data).toMatchObject({ beatIds: ["b1"], pickedTakeId: "t1" });
    expect(next && shotsOf(store, next).map(({ data }) => [data.beatIds, data.camera, data.pickedTakeId])).toEqual([[["b2"], "Close", undefined]]);
  });

  it("keeps the second scene's picture on its own lines", async () => {
    await open([{ id: "s1", beats: [{ id: "b1", line: "One" }] }, { id: "s2", frameAssetId: "f2", beats: [{ id: "b2", line: "Two" }] }]);
    mergeScenes(store, "s1", "s2");
    expect(store.get("scene", "s1")?.data.frameAssetId).toBeUndefined();
    expect(store.get("beat", "b2")?.data.frameAssetId).toBe("f2");
  });

  it("knows a later cut changed an approved scene, even after the scene was moved", async () => {
    await open(FILM);
    const cut = (name: string, number: number, frames: number, parentId?: string) => ({
      name, number, status: "ready" as const, basis: {}, format: { width: 1920, height: 1080, fps: 24 },
      mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 }, ...(parentId && { parentId }),
      sections: [{ id: `x${number}`, type: "still" as const, assetId: "a", frames, sceneId: "s1" }],
    });
    store.change("Cut", (tx) => tx.create("cut", { id: "c1", projectId: PROJECT, data: cut("Cut 01", 1, 24) }));
    setStatus(store, ["s1"], "approved");
    await settled(store);
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.change("Cut", (tx) => tx.create("cut", { id: "c2", projectId: PROJECT, data: cut("Cut 02", 2, 48, "c1") }));
    await settled(store);
    await new Promise((resolve) => setTimeout(resolve, 5));
    moveScene(store, "s1", 1);
    await settled(store);
    const scene = store.get("scene", "s1");
    if (!scene) throw new Error("The scene is gone.");
    const drift = driftOf(store, scene);
    const approved = await approvedAt(store, scene);
    expect(drift?.cut).toBe("Cut 02");
    expect(approved && drift && drift.at > approved && scene.updatedAt > drift.at).toBe(true);
  });

  it("does not join scenes from different parts of an imported film", async () => {
    const piece = (start: number, end: number) => ({ source: { cutId: "c", start, end } });
    await open([{ id: "s1", ...piece(0, 48), beats: [{ id: "b1", line: "One" }] }, { id: "s2", ...piece(96, 144), beats: [{ id: "b2", line: "Two" }] }]);
    expect(mergeScenes(store, "s1", "s2")).toBe(false);
    store.change("Give it a picture", (tx) => tx.patch("scene", "s2", { frameAssetId: "f" }));
    expect(mergeScenes(store, "s1", "s2")).toBe(true);
    expect(store.get("beat", "b2")?.data.frameAssetId).toBe("f");
  });

  it("keeps a hold where it was when it joins scenes", async () => {
    const second = { advance: { type: "frames" as const, frames: 24 } };
    await open([{ id: "s1", minFrames: 48, beats: [{ id: "b1", line: "One", ...second }] }, { id: "s2", beats: [{ id: "b2", line: "Two", ...second }] }]);
    const before = timesOf(store, PROJECT);
    mergeScenes(store, "s1", "s2");
    const after = timesOf(store, PROJECT);
    expect(after.beats.get("b2")).toEqual(before.beats.get("b2"));
    expect(after.total).toBe(before.total);
  });

  it("leaves approved scenes alone, and unlocks only to Revise", async () => {
    await open(FILM);
    setStatus(store, ["s1", "s2"], "approved");
    expect(mergeScenes(store, "s1", "s3")).toBe(false);
    expect(splitScene(store, "s1", 1)).toBeNull();
    expect(deleteScenes(store, ["s1", "s3"]).map(({ id }) => id)).toEqual(["s1"]);
    setStatus(store, ["s1"], "open");
    expect(store.get("scene", "s1")?.data.status).toBe("revise");
    await settled(store);
    expect(store.notice).toBeNull();
    expect(studio.entities.get("s1")?.data).toMatchObject({ status: "revise" });
  });

  it("copies lines and shots with a scene", async () => {
    await open(FILM);
    const scene = store.get("scene", "s1");
    if (scene) addShot(store, scene);
    const [copy] = duplicateScenes(store, ["s1"]);
    const copied = store.get("scene", copy);
    if (!scene || !copied) throw new Error("There is no copy.");
    expect(script()[1]).toEqual(script()[0]);
    expect(shotsOf(store, copied)[0]?.data.beatIds).toEqual(beatsOf(store, copied).map(({ id }) => id));
  });
});

describe("pasting a script", () => {
  it("reads Fountain", () => {
    const parsed = parseScript(`INT. BOARDROOM - DAY\n\nPercy points at a chart. Nobody looks.\n\nPERCY\n(sweating)\nSo, if you look at our\nthird quarter projections\n\nA phone rings.\n\nBRUNO (V.O.)\nPick up.\n\nCUT TO:\n\n.THE PORCH\n\nSFX: Birds`);
    expect(parsed).toEqual([
      { title: "INT. BOARDROOM - DAY", action: "Percy points at a chart. Nobody looks.", sound: "", beats: [
        { speaker: "PERCY", action: "sweating", line: "So, if you look at our third quarter projections" },
        { speaker: "BRUNO", action: "A phone rings.\nV.O.", line: "Pick up." },
        { line: "", action: "CUT TO:" },
      ] },
      { title: "THE PORCH", action: "", sound: "Birds", beats: [] },
    ]);
  });

  it("reads names with colons, numbered scenes and plain lines", () => {
    const parsed = parseScript(`Scene 1: The check-in\nNarrator: Send a private video when you have time.\nOn screen: WE REGRET ASKING.\n\nScene 2: The reply\nThey watch. They reply when they can: eventually.`);
    expect(parsed.map(({ title, beats }) => [title, ...beats.map(({ speaker, line }) => [speaker, line])])).toEqual([
      ["The check-in", ["Narrator", "Send a private video when you have time."], ["On screen", "WE REGRET ASKING."]],
      ["The reply", [undefined, "They watch. They reply when they can: eventually."]],
    ]);
  });

  it("goes in at the caret as one step and keeps the words on both sides", async () => {
    await open(FILM);
    const old = script();
    insertScript(store, PROJECT, parseScript("GAIL: Hello.\nBRUNO: Hi.\n\n# The bar\n\nPERCY: Two, please."), { sceneId: "s1", beatId: "b1", at: 5 });
    expect(script().slice(0, 3)).toEqual([
      ["The boardroom", "Bruno", "GAIL: Hello.", "BRUNO: Hi.", "finally has a minute.", "Percy: So, if you look at our projections"],
      ["The bar", "Percy: Two, please."],
      ["The callback", "Captain: Prepare for takeoff."],
    ]);
    store.undo();
    expect(script()).toEqual(old);
  });

  it("replaces the words that were chosen", async () => {
    await open([{ id: "s1", beats: [{ id: "b1", line: "Hello world again" }] }]);
    insertScript(store, PROJECT, parseScript("One.\nTwo."), { sceneId: "s1", beatId: "b1", at: 6, end: 11 });
    expect(script()).toEqual([["", "Hello", "One.", "Two.", "again"]]);
  });

  it("leaves a scene that has a shot where it is", async () => {
    await open([{ id: "s1", beats: [{ id: "b1" }] }]);
    const scene = store.get("scene", "s1");
    if (scene) addShot(store, scene);
    insertScript(store, PROJECT, parseScript("# One\nA: b"), { sceneId: "s1", beatId: "b1", at: 0 });
    expect(store.get("scene", "s1")).toBeDefined();
    expect(script()).toHaveLength(2);
  });

  it("fills an untouched scene", async () => {
    await open([{ id: "s1", beats: [{ id: "b1" }] }]);
    insertScript(store, PROJECT, parseScript("# One\nA: b\n\n# Two\nC: d"), { sceneId: "s1", beatId: "b1", at: 0 });
    expect(script()).toEqual([["One", "A: b"], ["Two", "C: d"]]);
  });
});

describe("find and replace", () => {
  it("changes a name everywhere as one step, in locked scenes only when asked", async () => {
    await open([
      { id: "s1", title: "The Department", beats: [{ id: "b1", speaker: "DEPARTMENT", line: "The department’s here." }] },
      { id: "s2", status: "approved", beats: [{ id: "b2", line: "Call the Department." }] },
    ]);
    const found = findInScript(store, PROJECT, "department");
    expect(found.map(({ count, locked }) => [count, locked])).toEqual([[1, false], [1, false], [1, false], [1, true]]);
    replaceMatches(store, found.filter(({ locked }) => !locked), "department", "Bureau");
    expect(script()).toEqual([["The Bureau", "BUREAU: The Bureau’s here."], ["", "Call the Department."]]);
    replaceMatches(store, findInScript(store, PROJECT, "department"), "department", "Bureau");
    expect(store.get("scene", "s2")?.data.status).toBe("revise");
    await settled(store);
    expect(store.notice).toBeNull();
    store.undo();
    expect(script()[1]).toEqual(["", "Call the Department."]);
    expect(store.get("scene", "s2")?.data.status).toBe("approved");
  });
});

describe("who says a line", () => {
  const FACE = { description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" as const };
  const said = () => {
    const { speaker, characterId } = store.get("beat", "b1")?.data ?? {};
    return [speaker, characterId];
  };
  async function openCast(): Promise<void> {
    await open([{ id: "s1", beats: [{ id: "b1", speaker: "GAIL", characterId: "gail", line: "Is it ready?" }] }]);
    store.change("Cast", (tx) => {
      for (const name of ["Gail", "Bruno"]) tx.create("character", { id: name.toLowerCase(), projectId: PROJECT, data: { name, ...FACE } });
    });
  }

  it("changes with the name when a name is replaced", async () => {
    await openCast();
    replaceMatches(store, findInScript(store, PROJECT, "gail"), "gail", "Bruno");
    expect(said()).toEqual(["Bruno", "bruno"]);
    replaceMatches(store, findInScript(store, PROJECT, "bruno"), "bruno", "A waiter");
    expect(said()).toEqual(["A waiter", undefined]);
  });

  it("comes back with an older name", async () => {
    await openCast();
    store.change("Set speaker", (tx) => tx.patch("beat", "b1", { speaker: "Bruno", characterId: "bruno" }));
    await settled(store);
    const scene = store.get("scene", "s1");
    const change = scene && (await sceneHistory(store, scene)).find(({ label }) => label === "Set speaker");
    if (!scene || !change) throw new Error("History is missing a step.");
    putBack(store, scene, change);
    expect(said()).toEqual(["GAIL", "gail"]);
  });

  it("comes back as nobody in the cast, when that is who it was before he tried others", async () => {
    await openCast();
    store.change("Name", (tx) => tx.patch("beat", "b1", { speaker: "A waiter", characterId: null }));
    await settled(store);
    for (const [speaker, characterId] of [["Gail", "gail"], ["Bruno", "bruno"]] as const) {
      store.edit("beat", "b1", "speaker", speaker, undefined, { characterId });
      store.endBurst();
      await settled(store);
    }
    const scene = store.get("scene", "s1");
    const change = scene && (await sceneHistory(store, scene)).find(({ label }) => label === "Edit line");
    if (!scene || !change) throw new Error("History is missing a step.");
    expect(change.changes).toMatchObject([{ before: "A waiter", after: "Bruno" }]);
    putBack(store, scene, change);
    expect(said()).toEqual(["A waiter", undefined]);
  });

  it("comes back with a name of its own for somebody in the cast", async () => {
    await openCast();
    store.change("Name", (tx) => tx.patch("beat", "b1", { speaker: "Gail (off screen)" }));
    store.change("Rename", (tx) => tx.patch("beat", "b1", { speaker: "Gail on the phone" }));
    await settled(store);
    const scene = store.get("scene", "s1");
    const change = scene && (await sceneHistory(store, scene)).find(({ label }) => label === "Rename");
    if (!scene || !change) throw new Error("History is missing a step.");
    putBack(store, scene, change);
    expect(said()).toEqual(["Gail (off screen)", "gail"]);
  });
});

describe("approving a scene", () => {
  it("keeps the ending that played, whatever the kit says later", async () => {
    await open([...FILM.slice(0, 1), { id: "end", title: "End", beats: [{ id: "e1", line: "Wait for it.", speaker: "On screen" }] }]);
    const plain = () => buildFilm([...store.list("project"), ...store.list("brand"), ...store.list("scene", PROJECT), ...store.list("beat", PROJECT)], { projectId: PROJECT }).segments.at(-1)?.picture;
    const script = plain();
    setStatus(store, ["end"], "approved");
    store.change("Kit", (tx) => {
      const brandId = tx.create("brand", { projectId: null, data: { name: "Al Dente", version: 1, logoAssetIds: [], fonts: [], colors: [], voice: "", claims: [], bannedWords: [], endCards: [{ text: "Dinner, but later." }], sonicAssetIds: [] } });
      tx.patch("project", PROJECT, { brandId });
    });
    expect(plain()).toEqual(script);
    setStatus(store, ["end"], "revise");
    const outro = { type: "card", template: "end", text: { title: "Dinner, but later." } };
    expect(plain()).toEqual(outro);
    setStatus(store, ["end"], "approved");
    expect(store.get("scene", "end")?.data).toMatchObject({ status: "approved", bookend: { text: "Dinner, but later." } });
    expect(plain()).toEqual(outro);
    await settled(store);
  });

  const asset = (media: "video" | "audio"): DataOf<"asset"> => ({
    sha256: newId(), name: "File", mime: "x/y", bytes: 1, media, durationMs: 1000, rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {},
  });
  const recipe = { provider: "higgsfield", model: "x", prompt: "", params: {}, referenceAssetIds: [] };
  /** A take lands, as the worker does it. */
  const land = (shotId: string, number: number) => {
    const id = `${shotId}-t${number}`;
    store.change("Take", (tx) => {
      tx.create("asset", { id: `${id}-file`, projectId: PROJECT, data: asset("video") });
      tx.create("take", { id, projectId: PROJECT, data: { shotId, number, assetId: `${id}-file`, recipe, status: "ready" } });
    });
    return id;
  };
  const shoot = (id: string, sceneId: string, beatIds: string[], order = "a0") =>
    store.change("Shot", (tx) => tx.create("shot", { id, projectId: PROJECT, data: { sceneId, order, beatIds, title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24 } }));
  const pick = (id: string) => store.get("shot", id)?.data.pickedTakeId;
  const playing = () => Object.fromEntries(timesOf(store, PROJECT).takes);
  const pictures = () => {
    const inFilm = [store.list("scene", PROJECT), store.list("beat", PROJECT), store.list("shot", PROJECT), store.list("take", PROJECT)];
    return buildFilm([...store.list("project"), ...store.list("asset"), ...inFilm.flat()], { projectId: PROJECT }).segments;
  };

  it("keeps the take that is playing, whatever lands later, and gives it up again on undo", async () => {
    await open(FILM);
    shoot("shot", "s1", ["b1", "b2"]);
    land("shot", 1);
    const newest = land("shot", 2);
    setStatus(store, ["s1"], "approved");
    expect(pick("shot")).toBe(newest);
    land("shot", 3);
    // Another shot of the same lines comes after it, so it does not take them over.
    const scene = store.get("scene", "s1");
    const extra = scene && addShot(store, scene);
    land(extra ?? "", 1);
    expect(playing()).toEqual({ shot: newest });
    for (let step = 0; step < 4; step += 1) store.undo();
    expect(store.get("scene", "s1")?.data.status).toBe("open");
    expect(pick("shot")).toBeUndefined();
    expect(playing()).toEqual({ shot: newest });
  });

  it("changes nothing on screen, also where shots share a line and he picked only one of them", async () => {
    await open(FILM);
    shoot("wide", "s1", ["b1", "b2"], "a0");
    shoot("close", "s1", ["b1"], "a1");
    land("wide", 1);
    const his = land("close", 1);
    store.change("Pick", (tx) => tx.patch("shot", "close", { pickedTakeId: his }));
    const before = pictures();
    expect(before.map(({ id }) => id).slice(0, 2)).toEqual([`take/close/${his}`, "take/wide/wide-t1"]);
    setStatus(store, ["s1"], "approved");
    expect(pictures()).toEqual(before);
    land("wide", 2);
    expect(pictures()).toEqual(before);
    store.undo();
    store.undo();
    expect(store.get("shot", "wide")?.data).toMatchObject({ beatIds: ["b1", "b2"] });
    expect(pick("wide")).toBeUndefined();
  });

  it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))("leaves every line as it was, however shots overlap (%i)", async (seed) => {
    const roll = dice(seed);
    const lines = ["b1", "b2", "b3", "b4"];
    await open([{ id: "s1", beats: lines.map((id) => ({ id, line: `Line ${id}.` })) }]);
    const shots = Array.from({ length: 2 + roll(4) }, (_, index) => `shot${index}`);
    for (const id of shots) {
      shoot(id, "s1", lines.filter(() => roll(2) === 0), `a${roll(6)}`);
      const takes = Array.from({ length: roll(3) }, (_, index) => land(id, index + 1));
      const chosen = takes[roll(takes.length + 1)];
      if (chosen) store.change("Pick", (tx) => tx.patch("shot", id, { pickedTakeId: chosen }));
    }
    const shotsNow = () => shots.map((id) => store.get("shot", id)?.data);
    const [before, plan] = [pictures(), shotsNow()];
    setStatus(store, ["s1"], "approved");
    const approved = (list: ReturnType<typeof pictures>) => list.map(({ at, frames, picture, id }) => ({ at, frames, picture, id }));
    expect(approved(pictures())).toEqual(approved(before));
    // What lands later in a shot that was on screen changes nothing either.
    const onScreen = [...timesOf(store, PROJECT).takes.keys()];
    for (const id of onScreen) land(id, 9);
    expect(approved(pictures())).toEqual(approved(before));
    for (const _ of onScreen) store.undo();
    store.undo();
    expect(store.get("scene", "s1")?.data.status).toBe("open");
    expect(shotsNow()).toEqual(plan);
    expect(pictures()).toEqual(before);
  });

  it("does it for several scenes as one step, and leaves his own picks alone", async () => {
    await open(FILM);
    shoot("one", "s1", ["b1", "b2"]);
    shoot("two", "s2", ["b3"]);
    const his = land("one", 1);
    land("one", 2);
    const newest = land("two", 1);
    store.change("Pick", (tx) => tx.patch("shot", "one", { pickedTakeId: his }));
    setStatus(store, ["s1", "s2"], "approved");
    expect([pick("one"), pick("two")]).toEqual([his, newest]);
    store.undo();
    expect([pick("one"), pick("two")]).toEqual([his, undefined]);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("pins only what is on screen, so a scene of stills still takes its first footage", async () => {
    await open(FILM);
    shoot("empty", "s1", ["b1"]);
    shoot("first", "s2", ["b3"], "a0");
    shoot("behind", "s2", ["b3"], "a1");
    land("first", 1);
    land("behind", 1);
    setStatus(store, ["s1", "s2"], "approved");
    expect([pick("empty"), pick("first"), pick("behind")]).toEqual([undefined, "first-t1", undefined]);
    const footage = land("empty", 1);
    expect(playing()).toMatchObject({ empty: footage, first: "first-t1" });
  });

  it("keeps what was on screen in Review, when that was an earlier cut", async () => {
    await open(FILM);
    shoot("one", "s1", ["b1"], "a0");
    shoot("two", "s1", ["b2"], "a1");
    shoot("his", "s2", ["b3"]);
    for (const shot of ["one", "his"]) land(shot, 1);
    const clip = (id: string, sceneId: string) => ({ id, type: "clip" as const, assetId: `${id}-t1-file`, sceneId, in: 0, frames: 24, fit: "cover" as const, muted: false });
    const mix = { tracks: [], scores: [], duckDb: 0, targetLufs: -14 };
    const data = { name: "Cut 1", number: 1, status: "ready" as const, sections: [clip("one", "s1"), clip("his", "s2")], mix, format: { width: 1920, height: 1080, fps: 24 }, basis: {} };
    store.change("Cut", (tx) => tx.create("cut", { id: "cut1", projectId: PROJECT, data }));
    for (const shot of ["one", "two", "his"]) land(shot, 2);
    store.change("Pick", (tx) => tx.patch("shot", "his", { pickedTakeId: "his-t2" }));
    const cut = store.get("cut", "cut1");
    const film = cut && filmFromCut(cut, [...store.list("asset"), ...store.list("scene", PROJECT)]);
    judgeScene(store, "s1", "approved", film);
    judgeScene(store, "s2", "approved", film);
    // He saw the first take of one shot, nothing of the other, and his own pick is his.
    expect([pick("one"), pick("two"), pick("his")]).toEqual(["one-t1", undefined, "his-t2"]);
  });

  it("does not give a line the voice of other words when both come back in one step", async () => {
    await open([{ id: "s1", beats: [{ id: "b1", line: "Hello world." }, { id: "b2", line: "Bye." }] }]);
    const say = (id: string, text: string) =>
      studio.write({
        label: "Voice",
        ops: [
          { op: "create", kind: "asset", id, projectId: PROJECT, data: { ...asset("audio"), origin: "scratch" } },
          { op: "create", kind: "job", id: `${id}-job`, projectId: PROJECT, data: { type: "voice", input: { text, voice: { engine: "scratch", voiceId: "af_heart", speed: 1 } }, status: "succeeded", result: { assetId: id }, attempt: 1 } },
        ],
      });
    await say("bye", "Bye.");
    setStatus(store, ["s1"], "approved");
    replaceMatches(store, findInScript(store, PROJECT, "world"), "world", "studio");
    await say("studio", "Hello studio.");
    await settled(store);
    await vi.waitFor(() => expect(timesOf(store, PROJECT).voices.get("b1")).toBe("studio"));
    const scene = store.get("scene", "s1");
    const change = scene && (await sceneHistory(store, scene)).find(({ changes }) => changes.some(({ before }) => before === "approved"));
    if (!scene || !change) throw new Error("History is missing a step.");
    putBack(store, scene, change);
    expect(store.get("scene", "s1")?.data.status).toBe("approved");
    expect(store.get("beat", "b1")?.data).toMatchObject({ line: "Hello world." });
    expect(store.get("beat", "b1")?.data.voiceAssetId).toBeUndefined();
    expect(store.get("beat", "b2")?.data.voiceAssetId).toBe("bye");
  });

  it("is the same in Review and from the history", async () => {
    await open(FILM);
    shoot("shot", "s1", ["b1", "b2"]);
    const newest = land("shot", 1);
    judgeScene(store, "s1", "approved");
    expect(pick("shot")).toBe(newest);
    judgeScene(store, "s1", "open");
    expect(store.get("scene", "s1")?.data.status).toBe("open");
    store.change("Unpick", (tx) => tx.patch("shot", "shot", { pickedTakeId: null }));
    await settled(store);
    const scene = store.get("scene", "s1");
    const change = scene && (await sceneHistory(store, scene)).find(({ changes }) => changes.some(({ field, before }) => field === "status" && before === "approved"));
    if (!scene || !change) throw new Error("History is missing a step.");
    putBack(store, scene, change);
    expect(store.get("scene", "s1")?.data.status).toBe("approved");
    expect(pick("shot")).toBe(newest);
  });
});

describe("other ways to say a line", () => {
  it("keeps the old line and every reason", async () => {
    await open(FILM);
    sayInstead(store, "b1", "Bruno has nine seconds.");
    const first = store.get("beat", "b1");
    const old = first?.data.alternates.find(({ text }) => text.startsWith("Bruno finally"));
    setReason(store, "b1", old?.id ?? "", "Too slow");
    sayInstead(store, "b1", "Bruno has nine seconds and a sandwich.");
    const beat = store.get("beat", "b1");
    if (!beat) throw new Error("The line is gone.");
    const { ways, picked } = waysToSay(beat.data);
    expect(ways.map(({ text, why }) => [text, why])).toEqual([
      ["Bruno finally has a minute.", "Too slow"],
      ["Bruno has nine seconds.", undefined],
      ["Bruno has nine seconds and a sandwich.", undefined],
    ]);
    expect(ways[picked]?.text).toBe(beat.data.line);
  });
});

describe("speakers", () => {
  it("are known names or capitals, not any sentence with a colon", async () => {
    await open(FILM);
    const known = speakersOf(store, PROJECT);
    expect(typedSpeaker("PERCY: hello", known)).toEqual({ speaker: { name: "Percy" }, rest: "hello" });
    expect(typedSpeaker("GAIL:", known)?.speaker.name).toBe("GAIL");
    expect(typedSpeaker("Remember this: never call", known)).toBeNull();
    expect(completeSpeaker("cap", known)?.name).toBe("Captain");
  });
});

describe("history", () => {
  it("reads a burst of typing as one change, and puts back a deleted line", async () => {
    await open(FILM);
    for (const line of ["Bruno has", "Bruno has a sandwich."]) {
      store.edit("beat", "b1", "line", line);
      store.endBurst();
    }
    removeBeat(store, "b2");
    await settled(store);
    const scene = store.get("scene", "s1");
    if (!scene) throw new Error("The scene is gone.");
    const moments = await sceneHistory(store, scene);
    const typed = moments.find(({ label }) => label === "Edit line");
    expect(typed?.changes).toMatchObject([{ before: "Bruno finally has a minute.", after: "Bruno has a sandwich." }]);
    const deleted = moments.find(({ label }) => label === "Delete line");
    if (!deleted || !typed) throw new Error("History is missing a step.");
    putBack(store, scene, deleted);
    putBack(store, scene, typed);
    expect(script()[0]).toEqual(["The boardroom", "Bruno finally has a minute.", "Percy: So, if you look at our projections"]);
  });
});

describe("putting a line back", () => {
  it("puts it between the lines it stood between", async () => {
    await open([{ id: "s1", beats: [{ id: "b1", line: "One" }, { id: "b2", line: "Two" }, { id: "b3", line: "Three" }] }]);
    removeBeat(store, "b2");
    await settled(store);
    const scene = store.get("scene", "s1");
    const deleted = scene && (await sceneHistory(store, scene)).find(({ label }) => label === "Delete line");
    if (!scene || !deleted) throw new Error("History is missing a step.");
    putBack(store, scene, deleted);
    expect(script()).toEqual([["", "One", "Two", "Three"]]);
  });
});

describe("lengths", () => {
  it("reads the ways people write one", () => {
    expect(["30", "1:30", "2m", "1.5", "0:04:12", "soon"].map((text) => parseLength(text, 24))).toEqual([720, 2160, 2880, 36, 108, null]);
    expect([0, 25, 26].map(shotLetter)).toEqual(["A", "Z", "AA"]);
  });
});

/** A small seeded generator, so a failure can be run again. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * sides);
  };
}

describe("a long session", () => {
  it.each([1, 2, 3, 4, 5, 6])("never loses a word, whatever the order of splits, joins, moves and pastes (seed %i)", async (seed) => {
    await open(FILM);
    const roll = dice(seed);
    let expected = words();
    const states: string[] = [];
    for (let step = 0; step < 90; step += 1) {
      const scenes = scenesOf(store, PROJECT);
      const beats = store.list("beat", PROJECT);
      const scene = scenes[roll(scenes.length)];
      const beat = beats[roll(beats.length)];
      if (!scene || !beat) throw new Error("The film is empty.");
      const seen = JSON.stringify(script());
      const at = scenes.indexOf(scene);
      const waiting = store.waitingCount;
      const id = `n${seed}x${step}`;
      switch (roll(8)) {
        case 0: splitBeat(store, beat.id, roll(beat.data.line.length + 1)); break;
        case 1: {
          const lines = beatsOf(store, scene);
          const [first, second] = [lines[0], lines[1]];
          if (first && second) mergeBeats(store, first.id, second.id);
          break;
        }
        case 2: splitScene(store, scene.id, roll(beatsOf(store, scene).length + 1)); break;
        case 3: {
          const next = scenes[at + 1];
          if (next) mergeScenes(store, scene.id, next.id);
          break;
        }
        case 4: moveScene(store, scene.id, roll(scenes.length)); break;
        case 5: moveBeat(store, beat.id, roll(2) ? 1 : -1); break;
        case 6: {
          const text = `GAIL: hello ${id}a\n\nThen ${id}b leaves\n\n# Heading ${id}c\n\nSFX: bang ${id}d\nBRUNO: bye ${id}e`;
          insertScript(store, PROJECT, parseScript(text), { sceneId: beat.data.sceneId, beatId: beat.id, at: roll(beat.data.line.length + 1) });
          expected = [...expected, ...wordsOf(`hello ${id}a then ${id}b leaves heading ${id}c bang ${id}d bye ${id}e`)].sort();
          break;
        }
        default: {
          addBeat(store, scene.id, roll(3), { line: `added ${id}` });
          expected = [...expected, ...wordsOf(`added ${id}`)].sort();
        }
      }
      expect(wordsSplitSafe(words())).toEqual(wordsSplitSafe(expected));
      if (store.waitingCount !== waiting) states.push(seen);
      if (step % 15 === 0) await settled(store);
    }
    await settled(store);
    expect(store.notice).toBeNull();
    const served = [...studio.entities.values()].filter((entity) => !entity.deleted && entity.kind === "beat").length;
    expect(served).toBe(store.list("beat", PROJECT).length);
    // Undo walks back through every step to the film he started with.
    for (const state of states.slice(-200).reverse()) {
      store.undo();
      expect(JSON.stringify(script())).toBe(state);
    }
    await settled(store);
    expect(store.notice).toBeNull();
  }, 20_000);

  it("reads any text without dropping a word", () => {
    const roll = dice(99);
    const parts = ["INT. BAR - DAY", "GAIL", "GAIL: yes", "(quietly)", "He waits.", "", "", "SFX: bang", "CUT TO:", "# Two", "3. Three", "@Mo", "Wait: what?", "ACTION: runs", "Title: A Film", "…", "http://a.b/c", "MUSIC: soft", "PERCY (V.O.)"];
    for (let round = 0; round < 400; round += 1) {
      const text = Array.from({ length: 1 + roll(14) }, () => parts[roll(parts.length)]).join("\n");
      const back = parseScript(text).map(({ title, action, sound, beats }) => [title ?? "", action, sound, ...beats.flatMap((beat) => [beat.speaker ?? "", beat.line, beat.action])].join(" ")).join(" ");
      const markers = new Set(["sfx", "action", "3"]);
      expect(wordsOf(back).filter((word) => !markers.has(word)), text).toEqual(wordsOf(text).filter((word) => !markers.has(word)));
    }
  });
});

/** A split inside a word makes two of it, so compare the letters and not the words. */
const wordsSplitSafe = (list: readonly string[]) => [...list.join("")].sort().join("");

describe("the clicks of a talk", () => {
  const cue = { advance: { type: "cue" as const } };
  const slides = () => {
    const entities = [store.list("project"), store.list("scene", PROJECT), store.list("beat", PROJECT)].flat();
    return clicksOf(buildFilm(entities)).map(({ beats }) => beats.map(({ line }) => line).join(" "));
  };

  it("keep their order through every edit of the script", async () => {
    ({ store, studio } = await openFilm(
      [
        { id: "s1", beats: [{ id: "b1", line: "One.", ...cue }, { id: "b2", line: "Two and three.", ...cue }] },
        { id: "s2", beats: [{ id: "b4", line: "Four.", ...cue }] },
      ],
      { type: "presentation" },
    ));
    // Half a line is not half a slide. The click stays at the end of the words.
    splitBeat(store, "b2", 4);
    expect(slides()).toEqual(["One.", "Two and three.", "Four."]);
    const second = beatsOf(store, scenesOf(store, PROJECT)[0]!)[2]!;
    // The click of a line that goes away stays with the slide.
    removeBeat(store, second.id);
    expect(slides()).toEqual(["One.", "Two", "Four."]);
    addBeat(store, "s1", 0, { line: "Zero." });
    moveScene(store, "s2", 0);
    expect(slides()).toEqual(["Four.", "Zero.", "One.", "Two"]);
    setClick(store, "b1", false);
    expect(slides()).toEqual(["Four.", "Zero.", "One. Two"]);
    store.undo();
    expect(slides()).toEqual(["Four.", "Zero.", "One.", "Two"]);
  });
});
