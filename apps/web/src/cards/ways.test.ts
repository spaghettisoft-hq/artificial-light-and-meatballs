import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redraw } from "../board/Draw";
import { finishUndo } from "../crew/ask";
import { drawingOf, stillRecipe } from "../production/drawing";
import { peopleIn } from "../production/read";
import { drawingNews } from "../production/stills";
import { type DataOf, type Entity, newId } from "../protocol";
import type { Store } from "../store";
import { beatsOf, cardWords, scenesOf, shotsOf } from "../story/read";
import { openFilm, PROJECT, settled } from "../test/film";
import { cardsOf } from "./cards";
import { addSceneAfter, otherWays, scenesAfter, takeWay, wantsPicture, type Way, whose } from "./ways";

let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
const PITCH = "p1";

const GEMINI: Way = { id: "w-gemini", by: "google", what: "The ump answers him", place: "instead", action: "Kroft leans on the podium.", camera: "Close, low", lines: [{ id: "g1", speaker: "Kroft", text: "Forty-one was great. Over." }, { id: "g2", speaker: "The ump", text: "Out.", action: "He doesn’t look up." }] };
const HIS: Way = { id: "w-his", by: "owner", what: "Nobody speaks", place: "instead", action: "An empty podium.", lines: [{ id: "h1", text: "", action: "The microphone hums." }] };
const AFTER: Way = { id: "w-after", by: "openai", what: "Left alone", place: "after", action: "The podium at night.", camera: "Wide", lines: [{ id: "o1", speaker: "Kroft", text: "Still here. Over." }] };

const studio = async (made: [kind: string, id: string, data: object, projectId?: string | null][]): Promise<void> => {
  await film.studio.write({ label: "Seed", ops: made.map(([kind, id, data, projectId = PROJECT]) => ({ op: "create", kind, id, projectId, data: { ...data } })) });
  await vi.waitFor(() => expect(made.every(([kind, id]) => store.get(kind as Entity["kind"], id))).toBe(true));
};
async function drawn(id: string, number: number): Promise<void> {
  const file: Partial<DataOf<"asset">> = { sha256: newId(), name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  await studio([["asset", `${id}-file`, file, null], ["take", id, { shotId: "shot1", number, assetId: `${id}-file`, recipe: stillRecipe(store, store.get("shot", "shot1")!), status: "ready" }]]);
}

beforeEach(async () => {
  localStorage.clear();
  film = await openFilm([
    { id: "s1", title: "The podium", beats: [{ id: "b1", speaker: "Kroft", line: "", action: "Felt thumb presses the button." }, { id: "b2", speaker: "Kroft", line: "Forty-one was great. Over." }] },
    { id: "s2", title: "The glare", beats: [{ id: "b3", speaker: "Kroft", line: "Safe." }] },
  ]);
  store = film.store;
  await studio([["shot", "shot1", { sceneId: "s1", order: "a0", beatIds: ["b1", "b2"], title: "", camera: "Medium shot", prompt: "", characterIds: [], params: {}, frames: 96 }]]);
  store.change("Ways", (tx) => {
    tx.patch("scene", "s1", { action: "A podium.", ways: [GEMINI, AFTER, HIS], way: { id: "w-claude", by: "anthropic", pitchId: PITCH } });
    tx.patch("beat", "b1", { from: { pitchId: PITCH, lineId: "c1" } });
    tx.patch("beat", "b2", { from: { pitchId: PITCH, lineId: "c2" }, pace: 0.8 });
  });
  await drawn("t1", 1);
});
afterEach(() => {
  cardsOf(store, PROJECT).dispose();
  store.close();
});

const scene = () => store.get("scene", "s1")!;
const said = () => beatsOf(store, scene()).map(({ data }) => [data.speaker, data.line, data.action]);
const next = () => takeWay(store, scene(), otherWays(scene())[0]!.id);
const FIRST = [["Kroft", "", "Felt thumb presses the button."], ["Kroft", "Forty-one was great. Over.", ""]];

describe("another way", () => {
  it("comes up in one step, with the one that was up among the others", async () => {
    expect(whose("google")).toBe("Gemini’s way");
    store.edit("beat", "b2", "line", "Forty-two was great. Over.", "Forty-one was great. Over.");
    store.edit("beat", "b2", "line", "Forty-one was great. Over.", "Forty-two was great. Over.");
    const was = next()!;
    expect(said()).toEqual([["Kroft", "Forty-one was great. Over.", ""], ["The ump", "Out.", "He doesn’t look up."]]);
    expect([scene().data.action, shotsOf(store, scene())[0]?.data.camera, scene().data.way]).toEqual(["Kroft leans on the podium.", "Close, low", { id: "w-gemini", by: "google", pitchId: PITCH, what: "The ump answers him" }]);
    // The line that both have is the same line, with its voice. Only what is new is marked.
    const [same, ump] = beatsOf(store, scene());
    expect(same?.id).toBe("b2");
    expect(was).toEqual({ "s1:action": "A podium.", [`${ump?.id}:line`]: "" });
    expect(shotsOf(store, scene())[0]?.data.beatIds).toEqual(["b2", ump?.id]);
    // His turn is next, and the first one is the last he comes back to.
    expect(otherWays(scene()).map(({ id }) => id)).toEqual(["w-his", "w-claude"]);
    expect(otherWays(scene())[1]).toEqual({ id: "w-claude", by: "anthropic", what: "", place: "instead", action: "A podium.", camera: "Medium shot", takeId: "t1", lines: [{ id: "c1", speaker: "Kroft", text: "", action: "Felt thumb presses the button." }, { id: "c2", speaker: "Kroft", text: "Forty-one was great. Over." }] });

    finishUndo(store, store.undo()!);
    expect(said()).toEqual(FIRST);
    expect(otherWays(scene())).toEqual([GEMINI, HIS]);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("goes round to where he began, with what he changed on the way, each with its own picture", async () => {
    next();
    expect(drawingOf(store, scene())?.take.id).toBe("t1");
    expect(wantsPicture(store, scene())).toBe(true);
    await settled(store);
    await drawn("t2", 2);
    expect([drawingOf(store, scene())?.take.id, wantsPicture(store, scene())]).toEqual(["t2", false]);
    const ump = beatsOf(store, scene())[1]!;
    store.edit("beat", ump.id, "line", "Out. Sorry.", "Out.");
    next();
    expect(said()).toEqual([[undefined, "", "The microphone hums."]]);
    // It has no camera of its own, so that stays.
    expect(shotsOf(store, scene())[0]?.data.camera).toBe("Close, low");
    next();
    expect(said()).toEqual(FIRST);
    expect([drawingOf(store, scene())?.take.id, wantsPicture(store, scene()), beatsOf(store, scene())[1]?.data.pace]).toEqual(["t1", false, 0.8]);
    next();
    expect(said()[1]).toEqual(["The ump", "Out. Sorry.", "He doesn’t look up."]);
    expect(drawingOf(store, scene())?.take.id).toBe("t2");
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("draws a way from its own words, and never on the picture of another", async () => {
    next();
    expect(redraw(store, scene(), "He sweats.")).toBe(true);
    const job = await vi.waitFor(() => {
      const found = [...film.studio.entities.values()].find((one) => one.kind === "job" && one.data.type === "draw");
      if (found?.kind !== "job") throw new Error("Nobody draws.");
      return found;
    });
    const { recipe } = job.data.input as { recipe: { prompt: string; params: Record<string, unknown> } };
    expect(recipe.prompt).toContain("Kroft leans on the podium.");
    expect(recipe.params).not.toHaveProperty("from");
  });

  it("has only its own people in the picture, and brings back who was in it and which shot each line is in", async () => {
    const person = (name: string) => ({ name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
    await studio([["character", "kroft", person("Kroft")], ["character", "moderator", person("The Moderator")], ["shot", "shot2", { sceneId: "s1", order: "a1", beatIds: ["b2"], title: "", camera: "Close", prompt: "", characterIds: [], params: {}, frames: 24 }]]);
    store.change("Cast", (tx) => tx.patch("shot", "shot1", { beatIds: ["b1"], characterIds: ["moderator"], leftOutIds: ["kroft"] }));
    const people = () => shotsOf(store, scene()).map((shot) => peopleIn(store, shot).map(({ id }) => id));
    const first = people();
    expect(first).toEqual([["moderator"], ["kroft"]]);
    next();
    next();
    // An empty podium, and nobody speaks.
    expect(people()).toEqual([[], []]);
    next();
    expect(people()).toEqual(first);
    expect(shotsOf(store, scene()).map(({ data }) => data.beatIds.map((id) => store.get("beat", id)?.data.from?.lineId))).toEqual([["c1"], ["c2"]]);
  });

  it("waits while the one that is up is being drawn, also when he said something since", async () => {
    const cards = cardsOf(store, PROJECT);
    redraw(store, scene(), "He sweats.");
    await vi.waitFor(() => expect(drawingNews(store, scene())?.type).toBe("drawing"));
    expect(cards.takeWay("s1", "w-gemini")).toBeUndefined();
    expect(said()).toEqual(FIRST);
  });

  it("opens a scene he called Ready, and one undo makes it Ready again", async () => {
    store.change("Ready", (tx) => tx.patch("scene", "s1", { status: "approved" }));
    next();
    expect(scene().data.status).toBe("revise");
    finishUndo(store, store.undo()!);
    expect([scene().data.status, said()]).toEqual(["approved", FIRST]);
    await settled(store);
    expect(store.notice).toBeNull();
  });
});

it("puts a scene that could come after this one right behind it, once", async () => {
  expect(otherWays(scene())).toHaveLength(2);
  expect(scenesAfter(store, scene())).toEqual([AFTER]);
  const id = addSceneAfter(store, scene(), AFTER);
  expect(scenesOf(store, PROJECT).map((each) => each.id)).toEqual(["s1", id, "s2"]);
  const added = store.get("scene", id)!;
  expect([added.data.title, beatsOf(store, added)[0]?.data.line, shotsOf(store, added)[0]?.data.camera]).toEqual(["Left alone", "Still here. Over.", "Wide"]);
  expect([scenesAfter(store, scene()), wantsPicture(store, added)]).toEqual([[], true]);
  finishUndo(store, store.undo()!);
  expect(scenesAfter(store, scene())).toEqual([AFTER]);
  await settled(store);
  expect(store.notice).toBeNull();
});

it("puts an end card behind it as a card, with nothing to draw", async () => {
  await studio([["character", "sloane", { name: "Sloane", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" }, null]]);
  const { camera: _, ...rest } = AFTER;
  const lines = [{ id: "e1", speaker: "Sloane", text: "Call somebody you like." }, { id: "e2", speaker: "On screen", text: "Whistle-Stop" }, { id: "e3", text: "", action: "SOUND: App send sound." }];
  const added = store.get("scene", addSceneAfter(store, scene(), { ...rest, what: "One last thing", action: "", lines }))!;
  expect(shotsOf(store, added).map(({ data }) => [data.camera, data.characterIds, data.leftOutIds])).toEqual([["", [], ["sloane"]]]);
  expect([cardWords(store, added), wantsPicture(store, added)]).toEqual(["Whistle-Stop", false]);
  // Somebody who is nobody in the cast is only heard too.
  const narrated = lines.map((line) => ({ ...line, id: `n${line.id}`, ...(line.speaker === "Sloane" && { speaker: "Voiceover" }) }));
  const other = store.get("scene", addSceneAfter(store, scene(), { ...rest, what: "The last word", action: "", lines: narrated }))!;
  expect([cardWords(store, other), wantsPicture(store, other)]).toEqual(["Whistle-Stop", false]);
  await settled(store);
});
