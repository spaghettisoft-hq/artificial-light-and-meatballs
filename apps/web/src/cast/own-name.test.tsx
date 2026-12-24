import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { goodOf } from "../cards/all-good";
import { voicesOf } from "../cards/voices";
import { isOldDrawing } from "../production/drawing";
import { drawingsFor } from "../production/stills";
import { type DataOf, newId } from "../protocol";
import { ScriptSurface } from "../script/ScriptSurface";
import { SpeakerField } from "../script/SpeakerField";
import { type Store, StoreProvider } from "../store";
import { namesakesOf, speakerLink } from "../story/speakers";
import { openFilm, PROJECT, settled } from "../test/film";
import { peopleHere } from "./parts";

let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
const person = (more: Partial<DataOf<"character">>): Partial<DataOf<"character">> => ({ name: "Kroft", description: "A tall man.", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", voice: { engine: "scratch", voiceId: "bm_lewis", speed: 0.8 }, ...more });
const file = (id: string) => ({ op: "create" as const, kind: "asset", id, projectId: null, data: { sha256: id, name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} } });
const shot = () => store.get("shot", "shot1")!;
/** The next drawing of the scene, as it would be asked for now. */
const next = () => drawingsFor(store, PROJECT, [shot()], [newId()])[0]!.recipe;
const now = () => ({ isOld: isOldDrawing(store, shot(), store.get("take", "t1")!), isGood: goodOf(store, PROJECT).ids.length === 1, takesAlong: next().referenceAssetIds, isHisVoice: voicesOf(store, PROJECT).get("Kroft")?.voiceId === "bm_lewis" });
const OWN = { isOld: false, isGood: true, takesAlong: [], isHisVoice: false };
/** ALM found somebody in another film, and he says Go there. */
async function goElsewhere(id = "theirs"): Promise<void> {
  await film.studio.write({ label: "Found", ops: [{ op: "create", kind: "character", id, projectId: null, data: person({ stage: "mockup", role: "main", mockups: [{ assetId: "front", description: "", wardrobe: "" }] }) }] });
  await film.studio.write({ label: "Go", ops: [{ op: "patch", id, baseRev: 1, patch: { stage: "approved", sheet: [{ id: "f", place: "front", assetId: "front", candidateIds: [] }] } }] });
  await vi.waitFor(() => expect(store.get("character", id)?.data.stage).toBe("approved"));
}

beforeEach(async () => {
  // A script he typed himself, so nobody in it is linked.
  film = await openFilm([{ id: "s1", title: "One", action: "A stage.", beats: [{ id: "b1", speaker: "Kroft", line: "Over." }, { id: "b2", speaker: "Kroft", line: "And out." }] }]);
  store = film.store;
  await film.studio.write({ label: "Seed", ops: [file("still"), file("front"), { op: "create", kind: "shot", id: "shot1", projectId: PROJECT, data: { sceneId: "s1", order: "a0", beatIds: ["b1", "b2"], title: "", camera: "Wide", prompt: "", characterIds: [], params: {}, frames: 48 } }] });
  await vi.waitFor(() => expect(store.get("shot", "shot1")).toBeTruthy());
});
afterEach(() => {
  cleanup();
  store.close();
});
async function drawn(): Promise<void> {
  await film.studio.write({ label: "Drawn", ops: [{ op: "create", kind: "take", id: "t1", projectId: PROJECT, data: { shotId: "shot1", number: 1, assetId: "still", recipe: next(), status: "ready" } }] });
  await vi.waitFor(() => expect(store.get("take", "t1")).toBeTruthy());
}

it("keeps whom the film has drawn as its own, when he says yes to another of that name somewhere else", async () => {
  await drawn();
  expect(now()).toEqual(OWN);
  await goElsewhere();
  expect(now()).toEqual(OWN);
  // One more line for the film's own is still theirs.
  expect(speakerLink(store, PROJECT, "Kroft")).toEqual({ speaker: "Kroft", characterId: null });
});

it("offers the other one in the script, and one line with them links them for the whole film", async () => {
  await drawn();
  await goElsewhere();
  render(<StoreProvider store={store}><ScriptSurface projectId={PROJECT}><SpeakerField beat={store.get("beat", "b1")!} readOnly={false} /></ScriptSurface></StoreProvider>);
  await userEvent.click(screen.getByRole("textbox", { name: "Speaker" }));
  await userEvent.pointer({ keys: "[MouseLeft>]", target: screen.getByRole("option", { name: "Kroft, from the cast" }) });
  expect(store.get("beat", "b1")?.data).toMatchObject({ speaker: "Kroft", characterId: "theirs" });
  expect(now()).toEqual({ isOld: true, isGood: false, takesAlong: ["front"], isHisVoice: true });
  // The other line only has the name, and is his as well.
  expect(voicesOf(store, PROJECT).size).toBe(1);
  store.undo();
  await settled(store);
  expect(now()).toEqual(OWN);
});

it("has somebody by name in a film that has drawn nobody of that name, as when he types Gail", async () => {
  await goElsewhere();
  expect([next().referenceAssetIds, voicesOf(store, PROJECT).get("Kroft")?.voiceId]).toEqual([["front"], "bm_lewis"]);
  expect(speakerLink(store, PROJECT, "Kroft").characterId).toBe("theirs");
});

it("takes somebody who is new in this very film once he says Go", async () => {
  await drawn();
  await film.studio.write({ label: "Found here", ops: [{ op: "patch", id: PROJECT, baseRev: store.get("project", PROJECT)!.rev, patch: { casting: [{ role: "Kroft", characterId: "theirs" }] } }] });
  await goElsewhere();
  await vi.waitFor(() => expect(store.get("project", PROJECT)?.data.casting).toHaveLength(1));
  expect(now()).toEqual({ isOld: true, isGood: false, takesAlong: ["front"], isHisVoice: true });
});

it("keeps somebody it has drawn when a second one of that name is approved, whoever comes first", async () => {
  await goElsewhere("z-first");
  await drawn();
  const before = now();
  expect(before).toMatchObject({ isOld: false, takesAlong: ["front"] });
  await goElsewhere("a-second");
  expect(now()).toEqual(before);
});

it("goes over to the second one of that name when he picks them, also where every line has the first", async () => {
  await goElsewhere("a-first");
  await drawn();
  await goElsewhere("z-second");
  const krofts = () => peopleHere(store, PROJECT).map(({ id }) => id);
  const offered = (id: string) => namesakesOf(store, store.get("beat", id)!).map(({ characterId }) => characterId);
  expect([krofts(), offered("b1"), offered("b2")]).toEqual([["a-first"], ["z-second"], ["z-second"]]);
  // No line is linked. One is enough, and nobody is drawn twice.
  store.change("Set speaker", (tx) => tx.patch("beat", "b1", { characterId: "z-second" }));
  expect([krofts(), next().referenceAssetIds, voicesOf(store, PROJECT).size]).toEqual([["z-second"], ["front"], 1]);
  expect(offered("b2")).toEqual(["a-first"]);
  // Every line is linked to the first. Then each can still go over.
  store.change("Set speaker", (tx) => ["b1", "b2"].forEach((id) => tx.patch("beat", id, { characterId: "a-first" })));
  store.change("Set speaker", (tx) => tx.patch("beat", "b1", { characterId: "z-second" }));
  expect(offered("b2")).toEqual(["z-second"]);
  store.change("Set speaker", (tx) => tx.patch("beat", "b2", { characterId: "z-second" }));
  expect(krofts()).toEqual(["z-second"]);
});
