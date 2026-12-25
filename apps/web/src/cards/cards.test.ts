import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishUndo } from "../crew/ask";
import { stillRecipe } from "../production/drawing";
import { type DataOf, type Entity, newId } from "../protocol";
import type { Store } from "../store";
import { timesOf } from "../story/read";
import { openFilm, PROJECT, settled } from "../test/film";
import { goodOf, sayAllGood } from "./all-good";
import { Cards, cardsOf, resumeCards } from "./cards";
import { changeNote, clearNote, draw, hear, noteOn } from "./keep";
import { listOf, type Mark, wish, withAnswer, YES } from "./note";
import { comingOf, queueOf } from "./stack";
import { hasOldVoice, voicesOf } from "./voices";

let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let cards: Cards;

const SCENES = ["s1", "s2", "s3"];
async function open(): Promise<void> {
  film = await openFilm(
    [
      { id: "s1", title: "Bridges", beats: [{ id: "b1", speaker: "Hollis", line: "Forty-one bridges." }] },
      { id: "s2", title: "The podium", beats: [{ id: "b2", speaker: "Kroft", line: "", action: "Felt thumb presses the button." }, { id: "b3", speaker: "Kroft", line: "Forty-one was great. Over." }] },
      { id: "s3", title: "The glare", beats: [{ id: "b4", speaker: "Kroft", line: "Ump called me safe. Over." }] },
    ],
    { workspace: "studio" },
  );
  store = film.store;
  const shot = (sceneId: string, beatIds: string[]) => ({ sceneId, order: "a0", beatIds, title: "", camera: "Medium shot", prompt: "", characterIds: [], params: {}, frames: 96 });
  await studio([["shot", "shot1", shot("s1", ["b1"])], ["shot", "shot2", shot("s2", ["b2", "b3"])], ["shot", "shot3", shot("s3", ["b4"])]]);
  for (const number of [1, 2, 3]) await drawn(`t${number}`, `shot${number}`, 1);
  cards = new Cards(store, PROJECT);
}

beforeEach(async () => {
  localStorage.clear();
  await open();
});
afterEach(() => {
  vi.useRealTimers();
  cards.dispose();
  for (const id of SCENES) clearNote(id);
  store.close();
});

async function studio(made: [kind: string, id: string, data: object, projectId?: string | null][]): Promise<void> {
  await film.studio.write({ label: "Seed", ops: made.map(([kind, id, data, projectId = PROJECT]) => ({ op: "create", kind, id, projectId, data: { ...data } })) });
  await vi.waitFor(() => expect(made.every(([kind, id]) => store.get(kind as Entity["kind"], id))).toBe(true));
}
const patch = (id: string, fields: object) => film.studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: film.studio.entities.get(id)?.rev ?? 0, patch: { ...fields } }] });
async function drawn(id: string, shotId: string, number: number, params: object = {}): Promise<void> {
  const file: Partial<DataOf<"asset">> = { sha256: newId(), name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  const recipe = stillRecipe(store, store.get("shot", shotId)!);
  await studio([["asset", `${id}-file`, file, null], ["take", id, { shotId, number, assetId: `${id}-file`, recipe: { ...recipe, params: { ...recipe.params, ...params } }, status: "ready" }]]);
}

const jobs = (type: string) => [...film.studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === type ? [one] : []));
const asked = () => jobs("crew").map(({ data }) => String(data.input.prompt).split("The director says: ")[1]);
/** The crew answers the oldest question that is open. */
async function answer(reply: string): Promise<void> {
  const job = await vi.waitFor(() => {
    const found = jobs("crew").find(({ data }) => data.status === "queued");
    if (!found) throw new Error("Nobody asked.");
    return found;
  });
  await patch(job.id, { status: "succeeded", result: { reply, changeIds: [], places: [] } });
}
let at = 1_000;
const say = (sceneId: string, text: string, id = newId()) => {
  at += 4_000;
  return hear(sceneId, { id, text, from: at, to: at + 2_000 });
};
const circle = (sceneId: string, id = newId()): void => {
  const mark: Mark = { id, at: at + 500, shape: "circle", box: { x: 0.4, y: 0.7, w: 0.2, h: 0.2 }, points: [[0.4, 0.7], [0.6, 0.9]] };
  draw(sceneId, mark, `t${sceneId.slice(1)}`);
};
const stateOf = (id: string) => cards.stack.find((card) => card.id === id)?.state;
const line = (id: string, field: "line" | "action" = "line") => store.get("beat", id)?.data[field];

it("writes what he says into the script, and has the picture made again with his marks", async () => {
  say("s2", "It has to be a phone.");
  circle("s2");
  await answer("words, picture\nact 1: His thumb presses the button in the app.\npicture: A phone, and not a radio.");
  await vi.waitFor(() => expect(line("b2", "action")).toBe("His thumb presses the button in the app."));
  expect(asked()[0]).toContain("“It has to be a phone.”");
  expect(noteOn("s2").was).toEqual({ "b2:action": "Felt thumb presses the button." });
  expect(stateOf("s2")).toBe("waiting");

  cards.leave("s2", "lit");
  expect(stateOf("s2")).toBe("making");
  // His words are here until the studio has them.
  expect(noteOn("s2").heard).toHaveLength(1);
  await vi.waitFor(() => expect(jobs("draw")).toHaveLength(1));
  await vi.waitFor(() => expect(noteOn("s2")).toEqual({ heard: [], marks: [] }));
  expect(stateOf("s2")).toBe("making");
  const { recipe } = jobs("draw")[0]?.data.input as { recipe: { params: Record<string, unknown> } };
  expect(recipe.params.from).toMatchObject({ takeId: "t2" });
  const sent = wish.parse(recipe.params.note);
  expect(sent.marks).toHaveLength(1);
  expect(listOf(sent)).toBe("Mark 1: It has to be a phone.\nIn short: A phone, and not a radio.");
  expect(comingOf(store, "s2")?.wish?.sentences).toEqual([{ text: "It has to be a phone.", marks: [1] }]);
});

it("lets him go on before anybody knows what he wants, and puts the scene where it belongs then", async () => {
  say("s1", "Yeah, that one’s good.");
  cards.leave("s1", "lit");
  say("s2", "Make him sweat.");
  cards.leave("s2", "lit");
  say("s3", "And that thing there, you know.");
  cards.leave("s3", "lit");
  expect(SCENES.map(stateOf)).toEqual(["moment", "moment", "moment"]);
  await answer("none");
  await answer("picture\npicture: He sweats.");
  await answer("unclear");
  await vi.waitFor(() => expect(SCENES.map(stateOf)).toEqual(["ready", "making", "waiting"]));
  // It is the next one he sees, with his words on it.
  expect(noteOn("s3")).toMatchObject({ isBack: true, heard: [{ text: "And that thing there, you know." }] });
  expect(cards.stack[2]).toMatchObject({ isBack: true });
  // He says it better, and that is what counts.
  say("s3", "The phone, make it bigger.");
  await answer("picture\npicture: A bigger phone.");
  await vi.waitFor(() => expect(noteOn("s3").answers).toHaveLength(2));
  cards.leave("s3", "lit");
  expect(stateOf("s3")).toBe("making");
});

it("is Ready when he says so, with his words still in it", async () => {
  say("s3", "Make it, the ump called me safe.");
  cards.leave("s3", "ready");
  await answer("words\nline 1: The ump called me safe. Over.");
  await vi.waitFor(() => expect(stateOf("s3")).toBe("ready"));
  expect(line("b4")).toBe("The ump called me safe. Over.");
  await settled(store);
  expect(store.notice).toBeNull();
});

it("opens a scene again when he thinks of something after all", async () => {
  cards.leave("s3", "ready");
  expect(stateOf("s3")).toBe("ready");
  say("s3", "No, shorter.");
  await answer("words\nline 1: Safe. Over.");
  await vi.waitFor(() => expect(line("b4")).toBe("Safe. Over."));
  expect(stateOf("s3")).toBe("waiting");
  await settled(store);
  expect(store.notice).toBeNull();
});

it("makes a Ready scene again when he asks for that, and never leaves unclear words on one", async () => {
  cards.leave("s3", "ready");
  cards.leave("s2", "ready");
  await vi.waitFor(() => expect([noteOn("s2").left, noteOn("s3").left]).toEqual([undefined, undefined]));
  cards.leave("s3", "again");
  expect(stateOf("s3")).toBe("making");
  expect(store.get("scene", "s3")?.data.status).toBe("revise");
  say("s2", "And that thing there, you know.");
  cards.leave("s2", "lit");
  await answer("unclear");
  await vi.waitFor(() => expect(noteOn("s2").isBack).toBe(true));
  expect(stateOf("s2")).toBe("waiting");
  await settled(store);
  expect(store.notice).toBeNull();
});

describe("a voice he asks for on a scene he called Ready", () => {
  const made = (id: string, voiceId: string, speed: number) => studio([
    ["asset", id, { sha256: id, name: id, mime: "audio/wav", bytes: 1, media: "audio", durationMs: 1000, rights: "cleared", origin: "scratch", silentOnly: false, workspace: "studio", tags: [], derived: {} }],
    ["job", `${id}-job`, { type: "voice", input: { text: line("b4"), voice: { engine: "scratch", voiceId, speed } }, status: "succeeded", result: { assetId: id }, attempt: 1 }],
  ]);
  beforeEach(async () => {
    const { voiceId, speed } = voicesOf(store, PROJECT).get("Kroft")!;
    await made("first", voiceId, speed);
    cards.leave("s3", "ready");
    await vi.waitFor(() => expect(noteOn("s3").heard.length + (noteOn("s3").sent ? 1 : 0)).toBe(0));
    expect(store.get("beat", "b4")?.data.voiceAssetId).toBe("first");
    say("s3", "He sounds too young.");
    await answer("voice\nvoice Kroft: Lewis, 0.9");
    await vi.waitFor(() => expect(noteOn("s3").answers).toHaveLength(1));
  });

  it("is on it when it is Ready again, although he went on before it was made", async () => {
    cards.leave("s3", "lit");
    await new Promise((done) => setTimeout(done, 30));
    expect(stateOf("s3")).toBe("moment");
    await made("second", "bm_lewis", 0.9);
    await vi.waitFor(() => expect(stateOf("s3")).toBe("ready"));
    expect(store.get("beat", "b4")?.data.voiceAssetId).toBe("second");
  });

  it("still comes when it takes too long, and Ready doesn't wait for ever", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    cards.leave("s3", "lit");
    vi.advanceTimersByTime(10_100);
    vi.useRealTimers();
    expect(stateOf("s3")).toBe("ready");
    expect(store.get("beat", "b4")?.data.voiceAssetId).toBeUndefined();
    await made("second", "bm_lewis", 0.9);
    expect(timesOf(store, PROJECT).voices.get("b4")).toBe("second");
  });
});

it("takes back that he went on as well, so nothing happens that he took back", async () => {
  for (const how of ["lit", "again", "ready"] as const) {
    say("s2", "Make him sweat.");
    cards.leave("s2", how);
    expect(stateOf("s2")).toBe("moment");
    await cards.takeBack("s2");
    await new Promise((done) => setTimeout(done, 20));
    expect([stateOf("s2"), jobs("draw")]).toEqual(["waiting", []]);
  }
});

it("says why a scene can't be made again, also when he said nothing about it", async () => {
  await studio([["scene", "s4", { order: "a9", title: "Logo", status: "open", action: "", sound: "" }], ["beat", "b9", { sceneId: "s4", order: "a0", speaker: "On screen", line: "Whistle-Stop", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] }]]);
  cards.leave("s4", "again");
  expect(noteOn("s4")).toMatchObject({ isBack: true, why: "There is nothing to draw in this scene." });
  expect(stateOf("s4")).toBe("waiting");
  cards.leave("s4", "ready");
  await vi.waitFor(() => expect(noteOn("s4").why).toBeUndefined());
  expect(stateOf("s4")).toBe("ready");
});

it("asks once about a thought with a pause in it", async () => {
  say("s2", "It has to be");
  await vi.waitFor(() => expect(asked()).toHaveLength(1));
  say("s2", "a phone.");
  await vi.waitFor(() => expect(asked().at(-1)).toContain("“It has to be a phone.”"));
  const [first, second] = jobs("crew");
  expect((first?.data.input.context as { about: string }).about).toBe((second?.data.input.context as { about: string }).about);
  await patch(first!.id, { status: "failed", error: "He went on." });
  await patch(second!.id, { status: "succeeded", result: { reply: "picture\npicture: A phone.", changeIds: [], places: [] } });
  await vi.waitFor(() => expect(noteOn("s2").answers).toHaveLength(1));
  expect(noteOn("s2").answers?.[0]?.ids).toHaveLength(2);
});

it("doesn't wait for him to stop talking", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  for (const text of ["He sweats.", "And he looks at the phone.", "And it glows."]) {
    say("s2", text);
    await vi.waitFor(() => expect(asked().at(-1)).toContain(text));
    vi.advanceTimersByTime(1_000);
  }
  expect(asked()).toEqual([expect.stringContaining("“He sweats.”"), expect.stringContaining("“He sweats. And he looks at the phone.”"), expect.stringContaining("“And it glows.”")]);
  // It knows that the others are still to come.
  expect(String(jobs("crew").at(-1)?.data.input.prompt)).toContain("What you answered to “He sweats. And he looks at the phone.” isn't in it yet");
});

it("asks again after the page was gone, and decides about a scene he had left", async () => {
  say("s2", "Make him sweat.");
  cards.leave("s2", "lit");
  await vi.waitFor(() => expect(asked()).toHaveLength(1));
  cards.dispose();
  store.close();
  await patch(jobs("crew")[0]!.id, { status: "failed", error: "Gone." });
  store = await film.reload();
  await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  cards = new Cards(store, PROJECT);
  expect(stateOf("s2")).toBe("moment");
  await answer("picture\npicture: He sweats.");
  await vi.waitFor(() => expect(stateOf("s2")).toBe("making"));
});

it("does again what was lost with the browser, and nothing twice", async () => {
  say("s2", "Make him sweat.");
  await answer("picture\npicture: He sweats.");
  await vi.waitFor(() => expect(noteOn("s2").answers).toHaveLength(1));
  cards.dispose();
  // It had asked for a drawing and said yes to a scene, and neither got to the disk.
  changeNote("s2", (note) => ({ ...note, left: "lit", sent: newId() }));
  say("s3", "I like it.");
  changeNote("s3", (note) => ({ ...withAnswer(note, { ids: note.heard.map(({ id }) => id), kinds: [], isUnclear: false, changeIds: [] }), left: "lit", sent: YES }));
  cards = new Cards(store, PROJECT);
  await vi.waitFor(() => expect(jobs("draw")).toHaveLength(1));
  await vi.waitFor(() => expect([noteOn("s2").heard, noteOn("s3").heard]).toEqual([[], []]));
  expect([stateOf("s2"), stateOf("s3")]).toEqual(["making", "ready"]);
  await new Promise((done) => setTimeout(done, 30));
  expect(jobs("draw")).toHaveLength(1);
});

it("never writes over what he types, and asks again when the line is another by then", async () => {
  document.body.innerHTML = '<span data-for="b4"><textarea></textarea></span>';
  const field = document.querySelector("textarea");
  say("s3", "Shorter.");
  await vi.waitFor(() => expect(asked()).toHaveLength(1));
  field?.focus();
  await answer("words\nline 1: Safe.");
  await new Promise((done) => setTimeout(done, 30));
  expect(line("b4")).toBe("Ump called me safe. Over.");
  store.edit("beat", "b4", "line", "I was safe, and you know it. Over.");
  store.endBurst();
  field?.blur();
  await vi.waitFor(() => expect(jobs("crew")).toHaveLength(2));
  expect(String(jobs("crew")[1]?.data.input.prompt)).toContain("I was safe, and you know it. Over.");
  expect(line("b4")).toBe("I was safe, and you know it. Over.");
  await answer("words\nline 1: I was safe. Over.");
  await vi.waitFor(() => expect(line("b4")).toBe("I was safe. Over."));
  document.body.innerHTML = "";
});

it("takes back his last sentence, its mark and its change, and leaves what came before", async () => {
  say("s2", "It is a phone.");
  await answer("words\nact 1: His thumb is on the phone.");
  await vi.waitFor(() => expect(line("b2", "action")).toBe("His thumb is on the phone."));
  say("s2", "And he says it was fine.");
  circle("s2");
  await answer("words\nline 2: It was fine. Over.");
  await vi.waitFor(() => expect(line("b3")).toBe("It was fine. Over."));
  expect(await cards.takeBack("s2")).toBe(true);
  expect([line("b2", "action"), line("b3")]).toEqual(["His thumb is on the phone.", "Forty-one was great. Over."]);
  expect([noteOn("s2").heard.length, noteOn("s2").marks.length]).toEqual([1, 0]);
  expect(await cards.takeBack("s2")).toBe(true);
  expect(line("b2", "action")).toBe("Felt thumb presses the button.");
  expect(await cards.takeBack("s2")).toBe(false);
});

it("changes the words of what we see that aren't true any more", async () => {
  store.edit("scene", "s2", "action", "Kroft holds up a cue card, and it is dark.");
  store.endBurst();
  say("s2", "It is a phone.");
  await answer("picture\nsee: a cue card > a phone with Whistle-Stop open\nsee: a red balloon > a kite\npicture: A phone.");
  await vi.waitFor(() => expect(store.get("scene", "s2")?.data.action).toBe("Kroft holds up a phone with Whistle-Stop open, and it is dark."));
  expect(noteOn("s2").was).toEqual({ "s2:action": "Kroft holds up a cue card, and it is dark." });
});

it("never puts an old answer over what he wrote, however often he writes", async () => {
  say("s2", "Cut the thumb.");
  for (const words of ["One.", "Two.", "Three."]) {
    const open = () => jobs("crew").filter(({ data }) => data.status === "queued");
    await vi.waitFor(() => expect(open()).toHaveLength(1));
    store.edit("beat", "b2", "action", words, line("b2", "action"));
    store.endBurst();
    await answer("words\ncut 1");
  }
  await vi.waitFor(() => expect(noteOn("s2").answers).toMatchObject([{ isUnclear: true, why: expect.stringContaining("yours stay") }]));
  expect(line("b2", "action")).toBe("Three.");
});

it("gives a voice to whoever says the lines, whatever the script calls them", async () => {
  await studio([["character", "c1", { name: "Dale", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" }]]);
  store.change("Cast him", (tx) => ["b3", "b4"].forEach((id) => tx.patch("beat", id, { characterId: "c1" })));
  say("s2", "He sounds too young.");
  await answer("voice\nvoice Kroft: Lewis, 0.9");
  await vi.waitFor(() => expect(noteOn("s2").answers?.[0]?.told).toBe("Kroft sounds like Lewis in 2 scenes."));
  expect(voicesOf(store, PROJECT).get("Kroft")).toMatchObject({ voiceId: "bm_lewis" });
  store.edit("character", "c1", "name", "Dale Kroft senior");
  expect(voicesOf(store, PROJECT).get("Kroft")).toMatchObject({ voiceId: "bm_lewis" });
});

it("puts new lines where they belong in whatever order they are said", async () => {
  say("s2", "Hollis starts, and he has the last word.");
  await answer("words\nadd 2 Hollis: Last.\nadd 0 Hollis: First.\nadd 2 Kroft: The very last.");
  const lines = () => store.list("beat", PROJECT).filter(({ data }) => data.sceneId === "s2");
  await vi.waitFor(() => expect(lines().map(({ data }) => data.line)).toEqual(["First.", "", "Forty-one was great. Over.", "Last.", "The very last."]));
  expect(store.get("shot", "shot2")?.data.beatIds).toEqual(lines().map(({ id }) => id));
});

it("keeps a camera he picks while the scene is being drawn, and draws it when that one is there", async () => {
  cards.leave("s2", "again");
  await vi.waitFor(() => expect(jobs("draw")).toHaveLength(1));
  await vi.waitFor(() => expect(stateOf("s2")).toBe("making"));
  const change = store.change("Move the camera", (tx) => tx.patch("shot", "shot2", { camera: "Close-up, low angle" }));
  cards.chooseCamera("s2", "Close-up, low angle", [change!]);
  expect(stateOf("s2")).toBe("waiting");
  cards.leave("s2", "lit");
  expect(stateOf("s2")).toBe("moment");
  expect(jobs("draw")).toHaveLength(1);
  await drawn("t2b", "shot2", 2);
  await patch(jobs("draw")[0]!.id, { status: "succeeded", result: { assetId: "t2b-file" } });
  await vi.waitFor(() => expect(jobs("draw")).toHaveLength(2));
  const { recipe } = jobs("draw")[1]?.data.input as { recipe: { prompt: string; params: { from?: { takeId: string; change: string } } } };
  expect(recipe.prompt).toContain("Close-up, low angle");
  expect(recipe.params.from).toEqual({ takeId: "t2b", change: "Without a mark: Camera: Close-up, low angle" });
});

it("knows what he did last on any card", async () => {
  say("s2", "It is a phone.");
  await answer("picture\npicture: A phone.");
  await vi.waitFor(() => expect(noteOn("s2").answers).toHaveLength(1));
  cards.leave("s2", "lit");
  await vi.waitFor(() => expect(noteOn("s2").heard).toEqual([]));
  expect(cards.lastDone).toMatchObject({ is: "made", sceneId: "s2" });
  at = Date.now() + 1_000;
  say("s2", "And it glows.");
  expect(cards.lastDone).toMatchObject({ is: "said", sceneId: "s2" });
  at = 1_000;
});

it("takes back that a scene is made again, with his words and marks on the picture they are about", async () => {
  say("s2", "It is a phone.");
  circle("s2");
  await answer("picture\npicture: A phone.");
  await vi.waitFor(() => expect(noteOn("s2").answers).toHaveLength(1));
  cards.leave("s2", "lit");
  await vi.waitFor(() => expect(noteOn("s2").heard).toEqual([]));
  expect(cards.unmake()).toBe("s2");
  expect(noteOn("s2")).toMatchObject({ takeId: "t2", heard: [{ text: "It is a phone." }], marks: [{ shape: "circle" }] });
  expect(stateOf("s2")).toBe("waiting");
  // It comes anyway. The one he drew on stays up.
  await drawn("t2b", "shot2", 2);
  expect(store.get("shot", "shot2")?.data.pickedTakeId).toBe("t2");
  expect(await cards.takeBack("s2")).toBe(true);
  expect(store.get("shot", "shot2")?.data.pickedTakeId).toBeUndefined();
  expect(cards.unmake()).toBeUndefined();
});

it("goes on in any room with what he said before the app closed", async () => {
  cards.dispose();
  say("s2", "Make him sweat.");
  resumeCards(store);
  await vi.waitFor(() => expect(asked()).toHaveLength(1));
  await answer("picture\npicture: He sweats.");
  await vi.waitFor(() => expect(noteOn("s2").answers).toHaveLength(1));
  cards = cardsOf(store, PROJECT);
});

/** Every kind of answer: what the crew says, where it lands, and what it is before and after. */
const KINDS = {
  line: { reply: "words\nline 2: It was fine.", next: "words\nline 2: It was fine. Over.", read: () => line("b3"), after: "It was fine.", last: "It was fine. Over.", his: () => store.edit("beat", "b3", "line", "Mine.") },
  act: { reply: "words\nact 1: He holds a phone.", next: "words\nact 1: He hides a phone.", read: () => line("b2", "action"), after: "He holds a phone.", last: "He hides a phone.", his: () => store.edit("beat", "b2", "action", "Mine.") },
  pace: { reply: "voice\npace 2: 0.8", next: "voice\npace 2: 0.7", read: () => store.get("beat", "b3")?.data.pace, after: 0.8, last: 0.7, his: () => store.change("Pace", (tx) => tx.patch("beat", "b3", { pace: 1.2 })) },
  "what we see": { reply: "picture\nsee: a cue card > a phone", next: "picture\nsee: a phone > a big phone", read: () => store.get("scene", "s2")?.data.action, after: "Kroft holds a phone.", last: "Kroft holds a big phone.", his: () => store.edit("scene", "s2", "action", "Kroft does not hold a cue card.") },
  camera: { reply: "picture\ncamera: Close-up", next: "picture\ncamera: Tight close-up", read: () => store.get("shot", "shot2")?.data.camera, after: "Close-up", last: "Tight close-up", his: () => store.edit("shot", "shot2", "camera", "From above") },
  voice: { reply: "voice\nvoice Kroft: Lewis, 0.9", next: "voice\nvoice Kroft: George, 0.9", read: () => store.get("project", PROJECT)?.data.voices?.kroft?.voiceId, after: "bm_lewis", last: "bm_george", his: () => store.change("Voice", (tx) => tx.patch("project", PROJECT, { voices: { kroft: { voiceId: "am_onyx", speed: 1 } } })) },
  cut: { reply: "words\ncut 2", next: "words\ncut 1", read: () => store.list("beat", PROJECT).filter(({ data }) => data.sceneId === "s2").map(({ id }) => id).join(), after: "b2", last: "", his: () => store.edit("beat", "b3", "line", "Mine.") },
};
type Kind = keyof typeof KINDS;
const EVERY = Object.keys(KINDS) as Kind[];

describe("an answer that comes to a scene that has moved on", () => {
  beforeEach(async () => {
    store.edit("scene", "s2", "action", "Kroft holds a cue card.");
    store.endBurst();
    await settled(store);
  });
  const askedTimes = (times: number) => vi.waitFor(() => expect(asked()).toHaveLength(times));

  it.each(EVERY)("asks again about what he changed himself meanwhile, and never writes over it: %s", async (kind) => {
    const { reply, read, his } = KINDS[kind];
    say("s2", "Change that.");
    await askedTimes(1);
    his();
    store.endBurst();
    const mine = read();
    await answer(reply);
    await askedTimes(2);
    expect(read()).toEqual(mine);
    await answer("none");
    await vi.waitFor(() => expect(noteOn("s2").answers).toHaveLength(1));
    expect(read()).toEqual(mine);
  });

  it.each<[string, string, () => void]>([
    ["somebody else says the line", "words\nline 2: It was fine.", () => store.change("Speaker", (tx) => tx.patch("beat", "b3", { speaker: "Hollis" }))],
    ["there is another line before it", "words\nline 2: It was fine.", () => store.change("Cut it", (tx) => tx.delete("b2"))],
    ["there is another line before a new one", "words\nadd 2 Hollis: Out at second.", () => store.change("Cut it", (tx) => tx.delete("b2"))],
    ["a line has another pace and is to be cut", "words\ncut 2", () => store.change("Pace", (tx) => tx.patch("beat", "b3", { pace: 1.2 }))],
  ])("asks again when %s", async (_, reply, his) => {
    say("s2", "Change that.");
    await askedTimes(1);
    his();
    const before = JSON.stringify(store.list("beat", PROJECT).map(({ data }) => data));
    await answer(reply);
    await askedTimes(2);
    expect(JSON.stringify(store.list("beat", PROJECT).map(({ data }) => data))).toBe(before);
  });

  it("asks again before it adds to what we see in a scene without a picture", async () => {
    await studio([["scene", "s4", { order: "a9", title: "New", status: "open", action: "A stage.", sound: "" }]]);
    say("s4", "He sweats.");
    await askedTimes(1);
    store.edit("scene", "s4", "action", "An empty stage. Nobody is here.");
    store.endBurst();
    await answer("picture\npicture: Kroft sweats.");
    await askedTimes(2);
    expect(store.get("scene", "s4")?.data.action).toBe("An empty stage. Nobody is here.");
    clearNote("s4");
  });

  it.each(EVERY)("goes on from what the answer before it wrote: %s", async (kind) => {
    const { reply, next, read, after, last } = KINDS[kind];
    vi.useFakeTimers({ toFake: ["performance"] });
    say("s2", "Change that.");
    await askedTimes(1);
    vi.advanceTimersByTime(2_000);
    say("s2", "And a bit more.");
    await askedTimes(2);
    const [first, second] = jobs("crew");
    // Both are here before anybody looks.
    await film.studio.write({ label: "Work", ops: [[first, reply], [second, next]].map(([job, text]) => ({ op: "patch" as const, id: (job as { id: string }).id, baseRev: film.studio.entities.get((job as { id: string }).id)?.rev ?? 0, patch: { status: "succeeded", result: { reply: text, changeIds: [], places: [] } } })) });
    if (kind === "cut") {
      // The numbers are others by now, so it is asked about the lines that are left.
      await askedTimes(3);
      return expect(read()).toBe(after);
    }
    await vi.waitFor(() => expect(read()).toEqual(last));
    expect(asked()).toHaveLength(2);
  });

  it.each(EVERY)("opens a scene he called Ready, and one undo makes it Ready as it was: %s", async (kind) => {
    const { reply, read, after } = KINDS[kind];
    const before = read();
    cards.leave("s2", "ready");
    await vi.waitFor(() => expect(noteOn("s2").sent).toBeUndefined());
    say("s2", "Change that after all.");
    await answer(reply);
    await vi.waitFor(() => expect(read()).toEqual(after));
    expect(store.get("scene", "s2")?.data.status).toBe("revise");
    await settled(store);
    expect(store.notice).toBeNull();
    await cards.takeBack("s2");
    expect([read(), store.get("scene", "s2")?.data.status]).toEqual([before, "approved"]);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it.each(EVERY)("does nothing any more once he has called the scene Ready without it: %s", async (kind) => {
    const { reply, read } = KINDS[kind];
    const before = read();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    say("s2", "Change that.");
    vi.advanceTimersByTime(15_000);
    vi.useRealTimers();
    expect(noteOn("s2").answers).toMatchObject([{ isUnclear: true }]);
    cards.leave("s2", "ready");
    await vi.waitFor(() => expect(noteOn("s2").heard).toEqual([]));
    await answer(reply);
    await new Promise((done) => setTimeout(done, 30));
    expect([read(), stateOf("s2")]).toEqual([before, "ready"]);
  });

  it("waits while a line has two versions and he hasn't chosen", async () => {
    let isOpen = true;
    const held = vi.spyOn(store, "heldEdit").mockImplementation((id, field) => (isOpen && id === "b3" && field === "line" ? ({ changeId: "c" } as ReturnType<Store["heldEdit"]>) : null));
    say("s2", "Change that.");
    await answer("words\nline 2: It was fine.");
    await new Promise((done) => setTimeout(done, 30));
    expect(line("b3")).toBe("Forty-one was great. Over.");
    isOpen = false;
    store.replica.poke();
    await vi.waitFor(() => expect(line("b3")).toBe("It was fine."));
    held.mockRestore();
  });

  it.each([["s2", "his caret is in what we see"], ["b3", "his caret is in a line"], ["shot2", "his caret is in the camera"]])("waits while %s: %s", async (id) => {
    document.body.innerHTML = `<span data-for="${id}"><textarea></textarea></span>`;
    document.querySelector("textarea")?.focus();
    say("s2", "Change that.");
    await answer("words\nline 2: It was fine.");
    await new Promise((done) => setTimeout(done, 30));
    expect(line("b3")).toBe("Forty-one was great. Over.");
    document.querySelector("textarea")?.blur();
    await vi.waitFor(() => expect(line("b3")).toBe("It was fine."));
    document.body.innerHTML = "";
  });
});

it("takes back a mark that no sentence is about by itself", async () => {
  say("s2", "It is a phone.");
  at += 60_000;
  circle("s2");
  expect(await cards.takeBack("s2")).toBe(true);
  expect([noteOn("s2").heard.length, noteOn("s2").marks.length]).toEqual([1, 0]);
});

it("brings a scene back when nobody answers, and still takes an answer that comes late", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  say("s2", "Make him sweat.");
  cards.leave("s2", "lit");
  vi.advanceTimersByTime(15_000);
  vi.useRealTimers();
  expect(stateOf("s2")).toBe("waiting");
  expect(noteOn("s2")).toMatchObject({ isBack: true, answers: [{ isUnclear: true, why: "The crew doesn’t answer right now. What you said is kept." }] });
  await answer("picture\npicture: He sweats.");
  await vi.waitFor(() => expect(noteOn("s2").answers).toMatchObject([{ isUnclear: false, kinds: ["picture"] }]));
});

it("gives somebody another voice in the whole film, except where he said yes", async () => {
  cards.leave("s3", "ready");
  const { voiceId, speed } = voicesOf(store, PROJECT).get("Hollis")!;
  const hollis = { voiceId, speed };
  say("s2", "He sounds too young.");
  await answer("voice\nvoice Kroft: Lewis, 0.9");
  await vi.waitFor(() => expect(noteOn("s2").answers?.[0]?.told).toBe("Kroft sounds like Lewis in 1 scene. One you called Ready keeps the old voice."));
  // In this film only. Nobody else's voice changes, and nobody is added to the cast.
  expect(store.get("project", PROJECT)?.data.voices).toEqual({ kroft: { voiceId: "bm_lewis", speed: 0.9 }, hollis });
  expect(store.list("character")).toEqual([]);
  expect(stateOf("s3")).toBe("ready");
  await cards.takeBack("s2");
  expect(store.get("project", PROJECT)?.data.voices).toBeUndefined();
});

describe("a new voice in scenes he called Ready", () => {
  const HIS = { voiceId: "bm_lewis", speed: 0.9 };
  let old = "";
  async function sound(id: string, text: string, voice: object): Promise<void> {
    await studio([["asset", id, { sha256: id, name: id, mime: "audio/wav", bytes: 1, media: "audio", durationMs: 1000, rights: "cleared", origin: "scratch", silentOnly: false, workspace: "studio", tags: [], derived: {} }], ["job", `${id}-job`, { type: "voice", input: { text, voice }, status: "succeeded", result: { assetId: id }, attempt: 1 }]]);
  }
  /** Scene three is Ready with the voice he heard. Then Kroft gets another one, said on scene two. */
  async function another(): Promise<void> {
    const { voiceId, speed } = voicesOf(store, PROJECT).get("Kroft")!;
    old = voiceId;
    await sound("first", line("b4")!, { engine: "scratch", voiceId, speed });
    cards.leave("s3", "ready");
    await vi.waitFor(() => expect(store.get("beat", "b4")?.data.voiceAssetId).toBe("first"));
    say("s2", "He sounds too young.");
    await answer("voice\nvoice Kroft: Lewis, 0.9");
    await vi.waitFor(() => expect(noteOn("s2").answers?.[0]?.kept).toMatchObject({ who: ["kroft"], sceneIds: ["s3"] }));
  }
  const press = () => cards.changeThere("s2", noteOn("s2").answers![0]!);
  const now = () => [stateOf("s3"), store.get("beat", "b4")?.data.voiceAssetId];
  const make = async (end: object): Promise<void> => {
    const job = await vi.waitFor(() => {
      const found = jobs("voice").find(({ data }) => data.status === "queued" && data.input.text === line("b4"));
      if (!found) throw new Error("Nobody asked for it.");
      return found;
    });
    expect(job.data.input.voice).toMatchObject(HIS);
    await patch(job.id, end);
  };

  it("stays as it was until he says so, and is Ready again with one undo for all of it", async () => {
    await another();
    expect(now()).toEqual(["ready", "first"]);
    // The card plays no line as his answer while this is true.
    const isOld = () => hasOldVoice(store, store.get("beat", "b4")!);
    expect(isOld()).toBe(true);
    press();
    expect(noteOn("s2").answers?.[0]?.isChangingThere).toBe(true);
    // Its voice isn't made yet, so it is as he left it.
    expect(now()).toEqual(["ready", "first"]);
    await studio([["asset", "second", { sha256: "second", name: "second", mime: "audio/wav", bytes: 1, media: "audio", durationMs: 1000, rights: "cleared", origin: "scratch", silentOnly: false, workspace: "studio", tags: [], derived: {} }]]);
    await make({ status: "succeeded", result: { assetId: "second" } });
    await vi.waitFor(() => expect(now()).toEqual(["ready", "second"]));
    expect(isOld()).toBe(false);
    expect(noteOn("s2").answers?.[0]?.told).toBe("Kroft sounds like Lewis in 1 scene. The one you called Ready has it too.");
    await settled(store);
    expect(store.notice).toBeNull();
    // It was open in between, and that is in its history.
    expect(film.studio.entities.get("s3")?.rev).toBe(4);

    const step = store.undo();
    finishUndo(store, step!);
    await vi.waitFor(() => expect(now()).toEqual(["ready", "first"]));
    expect(store.get("project", PROJECT)?.data.voices).toBeUndefined();
    expect(voicesOf(store, PROJECT).get("Kroft")?.voiceId).toBe(old);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("reaches everybody he named, and leaves whoever else speaks there as he heard them", async () => {
    // Hollis speaks in the Ready scene as well. He has another voice by now, and nobody asked for it there.
    await studio([["beat", "b5", { sceneId: "s3", order: "a5", speaker: "Hollis", line: "Out.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] }]]);
    const hollis = voicesOf(store, PROJECT).get("Hollis")!;
    await sound("hollis", "Out.", { engine: "scratch", voiceId: hollis.voiceId, speed: hollis.speed });
    await another();
    expect(store.get("beat", "b5")?.data.voiceAssetId).toBe("hollis");
    store.change("Another voice", (tx) => tx.patch("project", PROJECT, { voices: { ...store.get("project", PROJECT)?.data.voices, hollis: { voiceId: "bm_george", speed: 1 } } }));
    await sound("george", "Out.", { engine: "scratch", voiceId: "bm_george", speed: 1 });
    press();
    await sound("second", line("b4")!, { engine: "scratch", ...HIS });
    await vi.waitFor(() => expect(now()).toEqual(["ready", "second"]));
    expect(store.get("beat", "b5")?.data.voiceAssetId).toBe("hollis");
    // Now both of them in one sentence.
    say("s2", "They both sound too old.");
    await answer("voice\nvoice Hollis: Puck, 1\nvoice Kroft: Michael, 1");
    await vi.waitFor(() => expect(noteOn("s2").answers).toHaveLength(2));
    const both = noteOn("s2").answers![1]!;
    expect([both.kept?.who, both.told]).toEqual([["hollis", "kroft"], expect.stringMatching(/^Hollis sounds like Puck in .*Kroft sounds like Michael in /)]);
    cards.changeThere("s2", both);
    await sound("puck", "Out.", { engine: "scratch", voiceId: "am_puck", speed: 1 });
    await sound("michael", line("b4")!, { engine: "scratch", voiceId: "am_michael", speed: 1 });
    await vi.waitFor(() => expect([now(), store.get("beat", "b5")?.data.voiceAssetId]).toEqual([["ready", "michael"], "puck"]));
  });

  it("leaves a clip with its own sound alone", async () => {
    await studio([["asset", "clip", { sha256: "clip", name: "clip.mp4", mime: "video/mp4", bytes: 1, media: "video", durationMs: 4000, frames: 96, fps: 24, rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: { peaks: "p" } }], ["take", "t3b", { shotId: "shot3", number: 2, assetId: "clip", recipe: { provider: "upload", model: "", prompt: "", params: {}, referenceAssetIds: [] }, status: "ready" }]]);
    cards.leave("s3", "ready");
    say("s2", "He sounds too young.");
    await answer("voice\nvoice Kroft: Lewis, 0.9");
    await vi.waitFor(() => expect(noteOn("s2").answers?.[0]?.kept).toBeDefined());
    press();
    await vi.waitFor(() => expect(noteOn("s2").answers?.[0]?.isChangingThere).toBeUndefined());
    expect([stateOf("s3"), store.get("beat", "b4")?.data.voiceAssetId]).toEqual(["ready", undefined]);
    expect(jobs("voice").filter(({ data }) => data.status === "queued")).toEqual([]);
  });

  it("asks for no voice when local ones are turned off, and says why the scene stays as it was", async () => {
    await another();
    film.studio.setTools({ decided: true, selection: { tts: "none", stt: "none" } });
    await vi.waitFor(() => expect(store.tools.speaks).toBe(false));
    press();
    await vi.waitFor(() => expect(noteOn("s2").answers?.[0]?.told).toMatch(/^Voices are turned off on this computer/));
    expect(noteOn("s2").answers?.[0]?.isChangingThere).toBeUndefined();
    expect(now()).toEqual(["ready", "first"]);
    await new Promise((done) => setTimeout(done, 50));
    expect(jobs("voice").filter(({ data }) => data.status === "queued")).toEqual([]);
  });

  it("goes on after the page was gone", async () => {
    await another();
    press();
    cards.dispose();
    store.close();
    store = await film.reload();
    await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
    cards = new Cards(store, PROJECT);
    await sound("second", line("b4")!, { engine: "scratch", ...HIS });
    await vi.waitFor(() => expect(now()).toEqual(["ready", "second"]));
    await vi.waitFor(() => expect(localStorage.getItem(`alm.recast.${PROJECT}`)).toBeNull());
    await new Promise((done) => setTimeout(done, 30));
    expect(film.studio.entities.get("s3")?.rev).toBe(4);
  });

  it("says so when the voice can't be made, and changes nothing", async () => {
    await another();
    press();
    await make({ status: "failed", error: "No room." });
    await make({ status: "failed", error: "No room." });
    await vi.waitFor(() => expect(noteOn("s2").answers?.[0]?.told).toMatch(/stay as they were/));
    expect(now()).toEqual(["ready", "first"]);
  });

  it("is dropped when he takes the voice back first", async () => {
    await another();
    press();
    await cards.takeBack("s2");
    await sound("second", line("b4")!, { engine: "scratch", ...HIS });
    await new Promise((done) => setTimeout(done, 30));
    expect(now()).toEqual(["ready", "first"]);
  });
});

it("says one line slower, and leaves the others as they are", async () => {
  say("s2", "Slower, that last one.");
  await answer("voice\npace 2: 0.85");
  await vi.waitFor(() => expect(store.get("beat", "b3")?.data.pace).toBe(0.85));
  expect([store.get("project", PROJECT)?.data.voices, store.get("beat", "b2")?.data.pace, stateOf("s2")]).toEqual([undefined, undefined, "waiting"]);
  expect(cards.toHear).toEqual({ sceneId: "s2", beatIds: ["b3"] });
});

it("puts a line in and takes one out, and the shot goes along", async () => {
  say("s2", "Cut the thumb, and let Hollis answer.");
  await answer("words\ncut 1\nadd 2 Hollis: Out at second.");
  await vi.waitFor(() => expect(store.list("beat", PROJECT).filter(({ data }) => data.sceneId === "s2").map(({ data }) => [data.speaker, data.line])).toEqual([["Kroft", "Forty-one was great. Over."], ["Hollis", "Out at second."]]));
  const added = store.list("beat", PROJECT).find(({ data }) => data.line === "Out at second.")?.id;
  expect(store.get("shot", "shot2")?.data.beatIds).toEqual(["b3", added]);
  expect(Object.values(noteOn("s2").was ?? {})).toEqual(expect.arrayContaining(["", "Kroft: Felt thumb presses the button."]));
});

it("puts off what he puts off, and a scene that was made again goes to the back", async () => {
  expect(queueOf(cards.stack)).toEqual(["s1", "s2", "s3"]);
  cards.later("s1");
  expect(queueOf(cards.stack)).toEqual(["s2", "s3", "s1"]);
  await new Promise((done) => setTimeout(done, 5));
  await drawn("t2b", "shot2", 2, { note: { sentences: [{ text: "A phone.", marks: [] }], marks: [] } });
  await vi.waitFor(() => expect(queueOf(cards.stack)).toEqual(["s3", "s1", "s2"]));
});

it("puts off one that came back to him as well", () => {
  say("s2", "That thing there.");
  changeNote("s2", (note) => ({ ...note, isBack: true }));
  expect(queueOf(cards.stack)).toEqual(["s2", "s1", "s3"]);
  cards.later("s2");
  expect(queueOf(cards.stack)).toEqual(["s1", "s3", "s2"]);
});

describe("they're all good", () => {
  const states = () => SCENES.map((id) => store.get("scene", id)?.data.status);

  it("says yes to all that are done, in one step", async () => {
    expect(goodOf(store, PROJECT)).toEqual({ ids: SCENES, left: 0 });
    sayAllGood(store, PROJECT);
    expect(states()).toEqual(["approved", "approved", "approved"]);
    expect(store.notice).toBeNull();
    expect(goodOf(store, PROJECT).ids).toEqual([]);
    finishUndo(store, store.undo()!);
    expect(states()).toEqual(["open", "open", "open"]);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("leaves out what he said something about, what changed since, and what is being drawn", async () => {
    say("s1", "Make him sweat.");
    store.edit("beat", "b3", "action", "He dances on the podium.", "");
    expect(goodOf(store, PROJECT)).toEqual({ ids: ["s3"], left: 2 });
    sayAllGood(store, PROJECT);
    expect(states()).toEqual(["open", "open", "approved"]);
    expect(store.notice?.text).toBe("1 is ready, 2 still to come.");
    // What he said is still there.
    expect(noteOn("s1").heard).toHaveLength(1);
  });

  it("leaves out one that he wanted drawn again when that failed, also without a word about it", async () => {
    const recipe = stillRecipe(store, store.get("shot", "shot2")!);
    await studio([["take", "t2b", { shotId: "shot2", number: 2, recipe, status: "failed", reason: "ChatGPT didn’t draw it." }]]);
    expect(goodOf(store, PROJECT)).toEqual({ ids: ["s1", "s3"], left: 1 });
  });

  it("isn't there while less than half can be seen", async () => {
    const shot = { order: "a0", beatIds: [], title: "", camera: "Wide", prompt: "", characterIds: [], params: {}, frames: 48 };
    for (const id of ["s4", "s5", "s6", "s7"]) await studio([["scene", id, { order: `b${id}`, title: id, status: "open", action: "A park.", sound: "" }], ["shot", `shot-${id}`, { ...shot, sceneId: id }]]);
    expect(goodOf(store, PROJECT)).toEqual({ ids: [], left: 0 });
    await drawn("t4", "shot-s4", 1);
    expect(goodOf(store, PROJECT)).toEqual({ ids: [...SCENES, "s4"], left: 3 });
  });
});

it("draws a scene from a picture without a word, and takes it back with the picture", async () => {
  const { addPictures } = await import("./pictures");
  addPictures(store, "s2", [new File(["light"], "light.png", { type: "image/png" })]);
  cards.leave("s2", "lit");
  await vi.waitFor(() => expect(jobs("draw")).toHaveLength(1));
  const { note, from } = (jobs("draw")[0]!.data.input as { recipe: { params: { note: unknown; from: unknown } } }).recipe.params;
  const { pictures } = wish.parse(note);
  expect(pictures).toEqual([{ assetId: expect.any(String) }]);
  expect(from).toMatchObject({ takeId: "t2" });
  await vi.waitFor(() => expect(noteOn("s2").pictures).toBeUndefined());
  expect(cards.unmake()).toBe("s2");
  expect(noteOn("s2").pictures?.map(({ assetId }) => assetId)).toEqual(pictures?.map(({ assetId }) => assetId));
});
