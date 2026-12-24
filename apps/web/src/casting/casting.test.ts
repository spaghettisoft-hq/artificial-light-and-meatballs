import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNote, draw, hear, noteOn } from "../cards/keep";
import type { Mark } from "../cards/note";
import { stackOf, waitWords } from "../cards/stack";
import { voicesOf } from "../cards/voices";
import { decidedFront } from "../cast/front-choice";
import { missingIn, toApprove } from "../cast/making";
import { finishUndo } from "../crew/ask";
import { startWork } from "../crew/jobs";
import { isOldDrawing } from "../production/drawing";
import { drawingsFor, isInLine } from "../production/stills";
import { type DataOf, type Entity, newId } from "../protocol";
import type { Store } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import { Casting } from "./casting";
import { besides, newPeople, type Person, putInPlace, scenesWith, takenFromCast, troubleFor, versionsOf, waitedFor } from "./people";

let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let casting: Casting;
type Made = [kind: string, id: string, data: object, projectId?: string | null];

const person = (name: string, rest: Partial<DataOf<"character">> = {}) => ({ name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...rest });
const picture = (id: string): Made => ["asset", id, { sha256: id, name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} }];
const version = (assetId: string) => ({ assetId, description: `${assetId} hair.`, wardrobe: `${assetId} coat.` });
async function studio(made: Made[]): Promise<void> {
  await film.studio.write({ label: "Seed", ops: made.map(([kind, id, data, projectId = PROJECT]) => ({ op: "create", kind, id, projectId, data: { ...data } })) });
  await vi.waitFor(() => expect(made.every(([kind, id]) => store.get(kind as Entity["kind"], id))).toBe(true));
}
const patch = (id: string, fields: object) => film.studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: film.studio.entities.get(id)?.rev ?? 0, patch: { ...fields } }] });

beforeEach(async () => {
  localStorage.clear();
  film = await openFilm([
    { id: "s1", title: "The couch", action: "Dana waves from the couch.", beats: [{ id: "b1", speaker: "Host", line: "Say hi, Dana." }] },
    { id: "s2", title: "The park", action: "A bench.", beats: [{ id: "b2", speaker: "Dana", characterId: "dana", line: "Over." }, { id: "b3", speaker: "Moe", characterId: "moe", line: "Hm." }] },
    { id: "s3", title: "Logo", action: "A phone.", beats: [{ id: "b4", speaker: "Host", line: "The host says bye." }] },
  ]);
  store = film.store;
  await studio([
    ...["d1", "d2", "d3", "m1"].map(picture),
    ["character", "gail", person("Gail"), null],
    ["character", "moe", person("Moe", { stage: "mockup", role: "main", mockups: [version("m1")] }), null],
    ["character", "dana", person("Dana", { stage: "mockup", role: "main", mockups: ["d1", "d2", "d3"].map(version) }), null],
    ["character", "walker", person("A walker", { stage: "extra", role: "minor" }), null],
    ...["moe", "dana"].map((characterId): Made => ["job", `0-${characterId}-first`, { type: "mockup", input: { characterId }, status: "succeeded", result: {}, attempt: 1 }]),
    ...(["s1", "s2", "s3"] as const).map((sceneId, index): Made => ["shot", `shot${index + 1}`, { sceneId, order: "a0", beatIds: [["b1"], ["b2", "b3"], ["b4"]][index], title: "", camera: "Wide", prompt: "", characterIds: [], params: {}, frames: 48 }]),
  ]);
  const found = ["moe", "dana", "walker"].map((characterId) => ({ role: store.get("character", characterId)?.data.name ?? "", characterId }));
  store.change("Cast", (tx) => tx.patch("project", PROJECT, { casting: found }));
  casting = new Casting(store, PROJECT);
});
afterEach(() => {
  casting.dispose();
  for (const id of ["dana", "moe"]) clearNote(id);
  store.close();
});

const jobs = (type: string) => [...film.studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === type ? [one] : []));
/** What he asked for himself. The first ones came with the script. */
const asked = () => jobs("mockup").filter(({ id }) => !id.endsWith("-first"));
const get = (id: string): Person => store.get("character", id)!;
const stateOf = (id: string) => casting.stack.find((card) => card.id === id)?.state;
const say = (id: string, text: string) => hear(id, { id: newId(), text, from: Date.now(), to: Date.now() + 500 });
async function answer(reply: string): Promise<void> {
  const job = await vi.waitFor(() => {
    const found = jobs("crew").find(({ data }) => data.status === "queued");
    if (!found) throw new Error("Nobody asked.");
    return found;
  });
  await patch(job.id, { status: "succeeded", result: { reply, changeIds: [], places: [] } });
}

it("shows whom the script brought, in the order they come up, and which scenes wait for them", () => {
  // Dana is in the first scene by her name alone. Whoever only walks through is nobody to look at.
  expect(newPeople(store, PROJECT).map(({ id }) => id)).toEqual(["dana", "moe"]);
  expect(scenesWith(store, PROJECT, get("dana")).map(({ number }) => number)).toEqual([1, 2]);
  expect(waitedFor(store, store.get("scene", "s2")!).map(({ id }) => id).toSorted()).toEqual(["dana", "moe"]);
  expect(stackOf(store, PROJECT, {}).map(({ state }) => state)).toEqual(["making", "making", "waiting"]);
});

it("takes the picture he picked with its words, makes the rest of them, and draws the scenes that waited for nobody else", async () => {
  store.settings.change({ drawingsAtOnce: 2 });
  casting.pick("dana", "d2");
  casting.leave("dana", "ready");
  const { data } = get("dana");
  expect([data.stage, data.description, data.wardrobe, data.sheet]).toEqual(["approved", "d2 hair.", "d2 coat.", [expect.objectContaining({ place: "front", assetId: "d2" })]]);
  expect(stateOf("dana")).toBe("ready");
  await vi.waitFor(() => expect(jobs("develop").map(({ data: { input } }) => input.characterId)).toEqual(["dana"]));
  // Scene two still waits for Moe.
  await vi.waitFor(() => expect(jobs("draw").map(({ data: { input } }) => input.shotId).toSorted()).toEqual(["shot1", "shot3"]));
  expect(versionsOf(get("dana"))).toHaveLength(3);
  // Two are drawn at a time. Once nobody holds it up, it says that it is in line.
  const isNext = () => isInLine(store, store.get("scene", "s2")!);
  expect(isNext()).toBe(false);
  casting.extra("moe");
  expect(isNext()).toBe(true);
});

it("keeps the voice he heard, and a drawing isn't old when the rest of somebody is made", async () => {
  const heard = voicesOf(store, PROJECT).get("Moe")!;
  casting.leave("moe", "ready");
  expect(get("moe").data.voice).toEqual({ engine: "scratch", voiceId: heard.voiceId, speed: heard.speed });
  const shot = store.get("shot", "shot2")!;
  const { recipe } = drawingsFor(store, PROJECT, [shot], [newId()])[0]!;
  await studio([picture("t2-file"), ["take", "t2", { shotId: "shot2", number: 1, assetId: "t2-file", recipe, status: "ready" }]]);
  await settled(store);
  const isOld = () => isOldDrawing(store, store.get("shot", "shot2")!, store.get("take", "t2")!);
  expect(isOld()).toBe(false);
  const { sheet = [], wardrobe } = get("moe").data;
  await studio([picture("m-side")]);
  await patch("moe", { mannerisms: "Shrugs.", backstory: "A guard.", heightCm: 186, outfits: [{ id: "o1", name: "The coat", words: wardrobe }], usualOutfitId: "o1", sheet: [...sheet, { id: "side", place: "side", assetId: "m-side", candidateIds: [] }] });
  await vi.waitFor(() => expect(get("moe").data.mannerisms).toBe("Shrugs."));
  expect(isOld()).toBe(false);
});

it("asks for the rest of somebody only once the studio knows that he said yes", async () => {
  await settled(store);
  film.studio.isMute = true;
  // Nothing in the film changes with it, which would hold the job back by itself.
  store.change("Cast Moe", (tx) => tx.patch("character", "moe", { stage: "approved" }));
  startWork(store, "develop", PROJECT, { characterId: "moe" });
  await new Promise((done) => setTimeout(done, 150));
  expect(jobs("develop")).toEqual([]);
  film.studio.isMute = false;
  await vi.waitFor(() => expect(jobs("develop")).toHaveLength(1), { timeout: 8000 });
}, 12_000);

it("draws somebody only once the studio knows that he said yes", async () => {
  await settled(store);
  const [drawing] = drawingsFor(store, PROJECT, [store.get("shot", "shot2")!], [newId()]);
  expect(JSON.stringify(drawing?.recipe.params.shows)).toContain("moe");
  film.studio.isMute = true;
  store.change("Cast Moe", (tx) => tx.patch("character", "moe", { stage: "approved" }));
  startWork(store, "draw", PROJECT, drawing!);
  await new Promise((done) => setTimeout(done, 150));
  expect(jobs("draw")).toEqual([]);
  film.studio.isMute = false;
  await vi.waitFor(() => expect(jobs("draw")).toHaveLength(1), { timeout: 8000 });
}, 12_000);

it("has the one he drew on made again with what he said, and shows that next to it", async () => {
  casting.pick("dana", "d3");
  const mark: Mark = { id: "m", at: Date.now(), shape: "circle", box: { x: 0.4, y: 0.1, w: 0.2, h: 0.1 }, points: [[0.4, 0.1], [0.6, 0.2]] };
  say("dana", "Shorter hair.");
  draw("dana", mark, "d3");
  await answer("picture\npicture: Her hair is short.");
  await vi.waitFor(() => expect(noteOn("dana").answers).toHaveLength(1));
  casting.leave("dana", "lit");
  await vi.waitFor(() => expect(asked()).toHaveLength(1));
  const { input } = asked()[0]!.data;
  expect(input).toMatchObject({ characterId: "dana", count: 1, over: "d3", note: { sentences: [{ text: "Shorter hair." }], marks: [{ id: "m" }] } });
  expect(input.change).toContain("Shorter hair.");
  expect([stateOf("dana"), noteOn("dana").heard]).toEqual(["making", []]);

  await studio([picture("d4")]);
  await patch("dana", { mockups: [...["d1", "d2", "d3"].map(version), { ...version("d4"), over: "d3", note: input.note }] });
  await patch(asked()[0]!.id, { status: "succeeded", result: {} });
  await vi.waitFor(() => expect(stateOf("dana")).toBe("waiting"));
  const up = casting.upOf(get("dana"));
  expect([up?.assetId, besides(versionsOf(get("dana")), up).map(({ assetId }) => assetId)]).toEqual(["d4", ["d3", "d4"]]);
});

it("keeps the pictures side by side when another one arrives", async () => {
  const beside = (up: ReturnType<typeof casting.upOf>) => {
    const versions = versionsOf(get("dana"));
    // The card counts them by where they are in the list.
    return besides(versions, up).map((one) => `${versions.indexOf(one) + 1} ${one.assetId}`);
  };
  await studio(["d4", "d5", "d6"].map(picture));
  await patch("dana", { mockups: ["d1", "d2", "d3", "d4"].map(version) });
  await vi.waitFor(() => expect(versionsOf(get("dana"))).toHaveLength(4));
  // What the card held before the next one came is not the same object any more.
  const [first, fourth] = [versionsOf(get("dana"))[0], versionsOf(get("dana"))[3]].map((one) => structuredClone(one));
  const redrawn = { ...version("d6"), over: "d4" };
  await patch("dana", { mockups: [...["d1", "d2", "d3", "d4", "d5"].map(version), redrawn] });
  await vi.waitFor(() => expect(versionsOf(get("dana"))).toHaveLength(6));
  expect([beside(first), beside(fourth), beside(redrawn)]).toEqual([["1 d1", "2 d2", "3 d3"], ["4 d4", "5 d5"], ["4 d4", "6 d6"]]);
});

it("goes with all of them as they are lit, in one step", async () => {
  casting.pick("dana", "d3");
  casting.goWithAll();
  expect(["dana", "moe"].map((id) => [get(id).data.stage, get(id).data.description])).toEqual([["approved", "d3 hair."], ["approved", "m1 hair."]]);
  expect(waitWords(stackOf(store, PROJECT, {}))).toBeUndefined();
  await vi.waitFor(() => expect(jobs("develop")).toHaveLength(2));
  finishUndo(store, store.undo()!);
  expect(["dana", "moe"].map((id) => get(id).data.stage)).toEqual(["mockup", "mockup"]);
  expect(waitWords(stackOf(store, PROJECT, {}))).toBe("2 wait for two people");
});

it("says why there is no picture, and lets them through without one", async () => {
  await studio([["character", "ruth", person("Ruth", { stage: "mockup", role: "main" }), null]]);
  store.change("Cast", (tx) => tx.patch("project", PROJECT, { casting: [{ role: "Ruth", characterId: "ruth" }] }));
  // They are on their way as long as nobody says otherwise, and there is no empty card.
  expect(stateOf("ruth")).toBe("making");
  await studio([["job", "ruth-first", { type: "mockup", input: { characterId: "ruth" }, status: "failed", error: "ChatGPT didn’t draw it.", attempt: 1 }]]);
  expect([stateOf("ruth"), troubleFor(store, PROJECT, get("ruth"))]).toEqual(["waiting", "They couldn’t be drawn. ChatGPT didn’t draw it."]);
  casting.extra("ruth");
  expect(get("ruth").data.stage).toBe("extra");
});

it("forgets a mark on one version when he picks another", () => {
  casting.pick("dana", "d1");
  draw("dana", { id: "m", at: Date.now(), shape: "circle", box: { x: 0.4, y: 0.1, w: 0.2, h: 0.1 }, points: [[0.4, 0.1], [0.6, 0.2]] }, "d1");
  expect(casting.lit.map(({ person: { id } }) => id)).toEqual(["moe"]);
  casting.pick("dana", "d2");
  expect([noteOn("dana").marks, casting.lit.map(({ up }) => up.assetId)]).toEqual([[], ["d2", "m1"]]);
});

it("draws three others when he says nothing", async () => {
  casting.leave("moe", "again");
  await vi.waitFor(() => expect(asked()[0]?.data.input).toEqual({ characterId: "moe", count: 3 }));
  // They are on their way, and the old card isn't there again as if nothing had happened.
  expect(stateOf("moe")).toBe("making");
  // When drawing has to wait for days he can still go with one that is there.
  await patch(asked()[0]!.id, { notBefore: "2999-01-01T00:00:00Z", progress: { message: "Drawing waits until Saturday." } });
  await vi.waitFor(() => expect(stateOf("moe")).toBe("waiting"));
  expect(troubleFor(store, PROJECT, get("moe"))).toBe("Drawing waits until Saturday.");
});

it("changes who they are, their name and their voice while he talks, and takes it back", async () => {
  say("dana", "Call her Ruth, she's a retired pilot, and she sounds deeper.");
  await answer("words, voice\nname: Ruth\nwho: A retired pilot.\nvoice Dana: Kore, 0.9");
  await vi.waitFor(() => expect(get("dana").data).toMatchObject({ name: "Ruth", backstory: "A retired pilot.", voice: { voiceId: "af_kore", speed: 0.9 } }));
  expect([store.get("beat", "b1")?.data.line, store.get("beat", "b2")?.data.speaker, store.get("scene", "s1")?.data.action]).toEqual(["Say hi, Ruth.", "Ruth", "Ruth waves from the couch."]);
  expect(jobs("crew")[0]?.data.input.prompt).toMatch(/^Somebody new\./);
  await casting.takeBack("dana");
  expect([get("dana").data.name, store.get("beat", "b2")?.data.speaker, get("dana").data.backstory]).toEqual(["Dana", "Dana", undefined]);
});

it("lets an extra through", async () => {
  casting.extra("moe");
  expect([get("moe").data.stage, stateOf("moe")]).toEqual(["extra", "ready"]);
  expect(waitedFor(store, store.get("scene", "s2")!).map(({ id }) => id)).toEqual(["dana"]);
});

describe("somebody he has", () => {
  it("plays the part everywhere, in one step", async () => {
    store.change("Ready", (tx) => tx.patch("scene", "s1", { status: "approved" }));
    putInPlace(store, PROJECT, get("dana"), get("gail"));
    expect(store.get("character", "dana")).toBeUndefined();
    expect([store.get("beat", "b2")?.data.speaker, store.get("beat", "b2")?.data.characterId, store.get("beat", "b1")?.data.line, store.get("scene", "s1")?.data.action]).toEqual(["Gail", "gail", "Say hi, Gail.", "Gail waves from the couch."]);
    expect(takenFromCast(store, PROJECT).map(({ role, person: { id } }) => [role, id])).toEqual([["Dana", "gail"]]);
    expect(store.get("project", PROJECT)?.data.casting?.map(({ characterId }) => characterId)).toEqual(["moe", "gail", "walker"]);
    expect(newPeople(store, PROJECT).map(({ id }) => id)).toEqual(["moe"]);
    finishUndo(store, store.undo()!);
    expect([get("dana").data.name, store.get("beat", "b2")?.data.speaker, store.get("scene", "s1")?.data.status]).toEqual(["Dana", "Dana", "approved"]);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("can be changed for somebody else, and a role in the words stays a role", async () => {
    await studio([["character", "andrew", person("Andrew"), null]]);
    store.change("Cast", (tx) => {
      tx.patch("project", PROJECT, { casting: [...(store.get("project", PROJECT)?.data.casting ?? []), { role: "the host", characterId: "gail" }] });
      for (const id of ["b1", "b4"]) tx.patch("beat", id, { characterId: "gail" });
    });
    putInPlace(store, PROJECT, get("gail"), get("andrew"));
    expect(takenFromCast(store, PROJECT).map(({ role, person: { id } }) => [role, id])).toEqual([["the host", "andrew"]]);
    expect([store.get("beat", "b4")?.data.characterId, store.get("beat", "b4")?.data.line]).toEqual(["andrew", "The host says bye."]);
    // She is in the studio's cast, and stays there.
    expect(get("gail").data.name).toBe("Gail");
  });
});

describe("somebody he has said yes to", () => {
  /** Dana as she is once her sheet was made: approved from d2, with a side he approved and a happy face he didn't. */
  async function castDana(): Promise<void> {
    const drawnFrom = (id: string, from: string): Made => ["asset", id, { ...picture(id)[2], madeFrom: [from] }];
    await studio([drawnFrom("01-side", "d2"), drawnFrom("01-happy", "d2"), picture("his-own")]);
    const sheet = [{ id: "f", place: "front", assetId: "d2", candidateIds: [] }, { id: "s", place: "side", assetId: "01-side", candidateIds: [] }, { id: "h", place: "face", feeling: "happy", candidateIds: ["01-happy"] }, { id: "b", place: "back", assetId: "his-own", candidateIds: [] }];
    await patch("dana", { stage: "approved", description: "d2 hair.", wardrobe: "d2 coat.", sheet, referenceAssetIds: ["d2"], outfits: [{ id: "o", name: "The coat", words: "d2 coat." }], usualOutfitId: "o", recipes: [{ id: "r", provider: "codex", model: "m", words: "Old.", params: {}, referenceAssetIds: ["d2"] }] });
    await vi.waitFor(() => expect(get("dana").data.recipes).toHaveLength(1));
  }
  /** The same with a front that is older than any job, as in the studio, where ids go up with time. */
  async function castLongAgo(): Promise<void> {
    await castDana();
    await studio([picture("0-front")]);
    await patch("dana", { mockups: [version("0-front")], sheet: [{ id: "f", place: "front", assetId: "0-front", candidateIds: [] }] });
    await vi.waitFor(() => expect(versionsOf(get("dana"))).toHaveLength(1));
  }
  const drawnAs = async (id: string, takeId: string, shotId: string) => {
    const { recipe } = drawingsFor(store, PROJECT, [store.get("shot", shotId)!], [newId()])[0]!;
    await studio([picture(`${takeId}-file`), ["take", takeId, { shotId, number: 1, assetId: `${takeId}-file`, recipe, status: "ready" }]]);
    return id;
  };
  const redrawn = () => jobs("draw").map(({ data }) => data.input.shotId);
  /** Three new ones of what he asked for, as the worker writes them. */
  async function made(): Promise<void> {
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    const { note } = asked()[0]!.data.input;
    await studio(["e1", "e2", "e3"].map(picture));
    await patch("dana", { mockups: [...["d1", "d2", "d3"].map(version), ...["e1", "e2", "e3"].map((id) => ({ ...version(id), note }))] });
    await patch(asked()[0]!.id, { status: "succeeded", result: {} });
    await vi.waitFor(() => expect(versionsOf(get("dana"))).toHaveLength(6));
  }

  it("is as he left them, until he says something, and then can be made again in the same clothes", async () => {
    await castDana();
    expect([stateOf("dana"), casting.upOf(get("dana"))?.assetId]).toEqual(["ready", "d2"]);
    say("dana", "That looks nothing like her.");
    expect(stateOf("dana")).toBe("waiting");
    // Nobody goes with somebody he has by accident.
    expect(casting.lit.map(({ person: { id } }) => id)).toEqual(["moe"]);
    await answer("picture\npicture: She looks like herself.");
    casting.leave("dana", "lit");
    await vi.waitFor(() => expect(asked()[0]?.data.input).toMatchObject({ over: "d2" }));
    expect([get("dana").data.stage, stateOf("dana")]).toEqual(["approved", "making"]);
  });

  it("has a card also when no job says any more where they came from, and when they came from the cast", async () => {
    await studio([picture("g-front"), picture("b-front")]);
    const front = (assetId: string) => ({ sheet: [{ id: "f", place: "front", assetId, candidateIds: [] }] });
    await studio([["character", "elon", person("Elon", { stage: "approved", mockups: [version("d1")], ...front("d1") } as object), null], ["character", "bo", person("Bo", { likeness: "blocked", ...front("b-front") } as object), null]]);
    await patch("gail", front("g-front"));
    store.change("Cast", (tx) => tx.patch("project", PROJECT, { casting: ["elon", "gail", "bo", "walker"].map((characterId) => ({ role: characterId, characterId })) }));
    await vi.waitFor(() => expect(casting.stack.map(({ id, state }) => [id, state])).toEqual([["elon", "ready"], ["gail", "ready"]]));
    expect([casting.upOf(get("elon"))?.assetId, casting.upOf(get("gail"))?.assetId]).toEqual(["d1", "g-front"]);
    say("gail", "She is taller.");
    await answer("picture\npicture: She is taller.");
    casting.leave("gail", "lit");
    await vi.waitFor(() => expect(asked()[0]?.data.input).toMatchObject({ characterId: "gail", over: "g-front" }));
    // The picture she came with stays one of hers.
    await studio([picture("g-new")]);
    await patch("gail", { mockups: [{ ...version("g-new"), over: "g-front" }] });
    await patch(asked()[0]!.id, { status: "succeeded", result: {} });
    await vi.waitFor(() => expect(stateOf("gail")).toBe("waiting"));
    casting.leave("gail", "ready");
    expect([get("gail").data.sheet?.[0]?.assetId, get("gail").data.mockups?.map(({ assetId }) => assetId)]).toEqual(["g-new", ["g-front", "g-new"]]);
    clearNote("gail");
  });

  it("changes nothing until he says Go to a new one, and then everything is made from that", async () => {
    await castDana();
    await drawnAs("dana", "t1", "shot1");
    await drawnAs("dana", "t2", "shot2");
    store.change("Ready", (tx) => tx.patch("scene", "s2", { status: "approved" }));
    say("dana", "She is taller.");
    await answer("picture\npicture: She is taller.");
    casting.leave("dana", "lit");
    await made();
    await vi.waitFor(() => expect(stateOf("dana")).toBe("waiting"));
    expect([casting.upOf(get("dana"))?.assetId, besides(versionsOf(get("dana")), casting.upOf(get("dana"))).map(({ assetId }) => assetId)]).toEqual(["e1", ["e1", "e2", "e3"]]);
    expect([get("dana").data.sheet?.[0]?.assetId, redrawn()]).toEqual(["d2", []]);
    // A view of who she is now can still come in after them, and they stay his question.
    const [, , late] = picture("z-back");
    await studio([["asset", "z-back", { ...late, madeFrom: ["d2"] }]]);
    const { sheet: soFar = [] } = get("dana").data;
    await patch("dana", { sheet: [...soFar, { id: "q", place: "threeQuarter", candidateIds: ["z-back"] }] });
    await vi.waitFor(() => expect(get("dana").data.sheet).toHaveLength(5));
    expect(stateOf("dana")).toBe("waiting");
    await patch("dana", { sheet: soFar });
    await vi.waitFor(() => expect(get("dana").data.sheet).toHaveLength(4));

    const before = structuredClone(get("dana").data);
    casting.pick("dana", "e2");
    casting.leave("dana", "ready");
    const { data } = get("dana");
    expect(data.sheet).toEqual([
      { id: "f", place: "front", assetId: "e2", candidateIds: ["d2"] },
      { id: "s", place: "side", candidateIds: ["01-side"] },
      { id: "h", place: "face", feeling: "happy", candidateIds: ["01-happy"] },
      // A picture of his own is his.
      { id: "b", place: "back", assetId: "his-own", candidateIds: [] },
    ]);
    // The new face leads wherever only one of their pictures is shown.
    expect([data.wardrobe, data.outfits?.[0]?.words, data.recipes, data.mockups?.length, data.referenceAssetIds]).toEqual(["e2 coat.", "e2 coat.", [], 6, ["e2", "d2"]]);
    expect([stateOf("dana"), casting.upOf(get("dana"))?.assetId]).toEqual(["ready", "e2"]);
    // Who she was is nothing to approve, and doesn't count as drawn.
    const isMissing = (place: string, feeling?: string) => missingIn(store, get("dana").data).some((one) => one.place === place && one.feeling === feeling);
    expect([toApprove(store, data), isMissing("side"), isMissing("face", "happy"), isMissing("back")]).toEqual([[], true, true, false]);
    // Her open scene is drawn again. The one he called Ready isn't.
    await vi.waitFor(() => expect(redrawn()).toEqual(["shot1"]));
    expect(store.notice?.text ?? JSON.stringify(store.notice)).toContain("One scene you called Ready keeps the old Dana");
    expect(store.get("shot", "shot2")?.data.pickedTakeId).toBeUndefined();
    await vi.waitFor(() => expect(jobs("develop")).toHaveLength(1));
    // The new one is there, in front of the old one.
    const [, , side] = picture("new-side");
    await studio([["asset", "new-side", { ...side, madeFrom: ["e2"] }]]);
    const { sheet = [] } = get("dana").data;
    await patch("dana", { sheet: sheet.map((place) => (place.id === "s" ? { ...place, candidateIds: ["01-side", "new-side"] } : place)) });
    await vi.waitFor(() => expect(toApprove(store, get("dana").data).map(({ assetId }) => assetId)).toEqual(["new-side"]));
    await patch("dana", { sheet });
    await vi.waitFor(() => expect(toApprove(store, get("dana").data)).toEqual([]));

    // Taken back, she is who she was, also in the picture that is there, and he can choose again.
    finishUndo(store, store.undo()!);
    await vi.waitFor(() => expect(store.get("shot", "shot1")?.data.pickedTakeId).toBe("t1"));
    // Undo loses no picture, so the one he took back waits behind her front.
    expect(get("dana").data).toEqual({ ...before, sheet: before.sheet?.map((place) => (place.id === "f" ? { ...place, candidateIds: ["e2"] } : place)) });
    expect(stateOf("dana")).toBe("waiting");
  });

  it("says why nothing came of it, and tries again with the same photo and words, or stays with the one he has", async () => {
    await castLongAgo();
    say("dana", "She is taller.");
    await answer("picture\npicture: She is taller.");
    casting.leave("dana", "lit");
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    const { settings: _, ...input } = asked()[0]!.data.input;
    await patch(asked()[0]!.id, { status: "failed", error: "ChatGPT didn’t draw it." });
    await vi.waitFor(() => expect(casting.stack.find(({ id }) => id === "dana")).toMatchObject({ state: "waiting", trouble: expect.stringContaining("ChatGPT didn’t draw it.") }));
    casting.leave("dana", "again");
    await vi.waitFor(() => expect(asked()).toHaveLength(2));
    expect(asked()[1]!.data.input).toMatchObject(input);
    // Again nothing, and he leaves it at that.
    await patch(asked()[1]!.id, { status: "failed", error: "ChatGPT didn’t draw it." });
    await vi.waitFor(() => expect(stateOf("dana")).toBe("waiting"));
    casting.leave("dana", "ready");
    expect([stateOf("dana"), get("dana").data.sheet?.[0]?.assetId]).toEqual(["ready", "0-front"]);
  });

  it("lets go of what didn't come when he says yes to somebody new as they are", async () => {
    say("dana", "She is taller.");
    await answer("picture\npicture: She is taller.");
    casting.leave("dana", "lit");
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    await patch(asked()[0]!.id, { status: "failed", error: "ChatGPT didn’t draw it." });
    await vi.waitFor(() => expect(troubleFor(store, PROJECT, get("dana"))).toBeDefined());
    await studio([picture("0-front")]);
    await patch("dana", { mockups: [version("0-front")] });
    await vi.waitFor(() => expect(versionsOf(get("dana"))).toHaveLength(1));
    casting.leave("dana", "ready");
    expect([get("dana").data.stage, stateOf("dana")]).toEqual(["approved", "ready"]);
  });

  it("keeps his words when there is no room until another day", async () => {
    await castLongAgo();
    say("dana", "She is taller.");
    await answer("picture\npicture: She is taller.");
    casting.leave("dana", "lit");
    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    await patch(asked()[0]!.id, { notBefore: "2999-01-01T00:00:00Z", progress: { message: "Drawing waits until Saturday." } });
    await vi.waitFor(() => expect(stateOf("dana")).toBe("waiting"));
    say("dana", "And older.");
    await answer("picture\npicture: She is older.");
    casting.leave("dana", "again");
    await vi.waitFor(() => expect(noteOn("dana")).toMatchObject({ isBack: true, why: "Drawing waits until Saturday.", heard: [{ text: "And older." }] }));
    expect(stateOf("dana")).toBe("waiting");
  });

  it("doesn't ask on their page about the one he has just left for an older one", async () => {
    await castDana();
    casting.pick("dana", "d1");
    casting.leave("dana", "ready");
    expect(get("dana").data.sheet?.[0]).toMatchObject({ assetId: "d1", candidateIds: ["d2"] });
    // What waits behind the front and is newer than this is asked about there.
    expect(decidedFront("dana", undefined) >= "d2").toBe(true);
    expect(stateOf("dana")).toBe("ready");
  });

  it("doesn't hold up a drawing that was on its way when he said Go", async () => {
    await castDana();
    await drawnAs("dana", "t1", "shot1");
    startWork(store, "draw", PROJECT, drawingsFor(store, PROJECT, [store.get("shot", "shot1")!], [newId()])[0]!);
    await vi.waitFor(() => expect(redrawn()).toEqual(["shot1"]));
    casting.pick("dana", "d3");
    casting.leave("dana", "ready");
    await vi.waitFor(() => expect(get("dana").data.sheet?.[0]?.assetId).toBe("d3"));
    await settled(store);
    expect(store.get("shot", "shot1")?.data.pickedTakeId).toBeUndefined();
  });

  it("stays who they are when he says Go to the one he has", async () => {
    await castDana();
    say("dana", "She is taller.");
    await answer("picture\npicture: She is taller.");
    casting.leave("dana", "lit");
    await made();
    await vi.waitFor(() => expect(stateOf("dana")).toBe("waiting"));
    const { rev } = get("dana");
    casting.pick("dana", "d2");
    casting.leave("dana", "ready");
    expect([stateOf("dana"), get("dana").rev, jobs("develop").length]).toEqual(["ready", rev, 0]);
  });
});
