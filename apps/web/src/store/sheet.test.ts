// Two devices at one character's sheet.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type DataOf, newId } from "../protocol";
import { FakeStudio } from "../test/studio";
import { Api, type Fetch } from "./api";
import { mergeCharacter } from "./merge/character";
import { Store } from "./store";

type Character = DataOf<"character">;
type Place = NonNullable<Character["sheet"]>[number];

const place = (id: string, view: Place["place"], extra: Partial<Place> = {}): Place => ({ id, place: view, candidateIds: [], ...extra });
const sheet = (was: Place[], mine: Place[], theirs: Place[]) => mergeCharacter({ sheet: was }, { sheet: mine }, { sheet: theirs }).merged.sheet as Place[];
const front = place("f", "front", { assetId: "old" });

it("keeps both when they fill different places", () => {
  const mine = [front, place("s", "side", { assetId: "s1" })];
  const theirs = [{ ...front, candidateIds: ["try"] }, place("b", "back", { assetId: "b1" })];
  const merged = sheet([front], mine, theirs);
  expect(merged.toSorted((a, b) => (a.id < b.id ? -1 : 1))).toEqual([theirs[1], theirs[0], mine[1]]);
});

it("chooses mine and keeps theirs to choose from when both approve one", () => {
  const mine = { ...front, assetId: "mine", candidateIds: ["old"] };
  const theirs = { ...front, assetId: "theirs", candidateIds: ["old"] };
  expect(sheet([front], [mine], [theirs])).toEqual([{ ...mine, candidateIds: ["old", "theirs"] }]);
  // The same when each made the place, with an id of its own.
  const [one, ...none] = sheet([], [place("m", "front", { assetId: "mine" })], [place("t", "front", { assetId: "theirs", candidateIds: ["try"] })]);
  expect([one?.assetId, one?.candidateIds, none]).toEqual(["mine", ["try", "theirs"], []]);
  // Poses are never the same place.
  expect(sheet([], [place("m", "pose")], [place("t", "pose")])).toHaveLength(2);
});

it("takes a view and its feeling from one of them", () => {
  const side = { ...front, place: "side" as const };
  const angry = { ...front, place: "face" as const, feeling: "angry" as const };
  expect(sheet([front], [side], [angry])).toEqual([side]);
  expect(sheet([front], [angry], [side])).toEqual([angry]);
  expect(sheet([angry], [{ ...angry, label: "Mine" }], [side])).toEqual([{ ...side, label: "Mine" }]);
});

it("never puts a picture in a clip or a clip in a view", () => {
  const empty = place("f", "front");
  const clip = place("f", "clip", { candidateIds: ["walk"] });
  const drawn = { ...empty, assetId: "drawn", candidateIds: ["try"] };
  const both = (mine: Place, theirs: Place) => mergeCharacter({ sheet: [empty], referenceAssetIds: ["x"] }, { sheet: [mine], referenceAssetIds: ["x"] }, { sheet: [theirs], referenceAssetIds: ["x"] }).merged;
  // Whoever made it something else decides what it holds, and the pile keeps the other's pictures.
  for (const [mine, theirs] of [[clip, drawn], [drawn, clip]] as const) expect(both(mine, theirs)).toEqual({ sheet: [clip], referenceAssetIds: ["x", "drawn", "try"] });
  expect(both(clip, { ...empty, label: "Theirs" })).toEqual({ sheet: [{ ...clip, label: "Theirs" }], referenceAssetIds: ["x"] });
});

it("fills a place I only looked at with their picture", () => {
  const [one] = sheet([], [place("m", "front", { candidateIds: ["a"] })], [place("t", "front", { assetId: "theirs" })]);
  expect([one?.assetId, one?.candidateIds]).toEqual(["theirs", ["a"]]);
});

it("never loses a picture they just approved", () => {
  const theirs = { ...front, assetId: "new", candidateIds: ["old"] };
  expect(sheet([front], [], [theirs])).toEqual([theirs]);
  // Nothing new was chosen there, so what I took away stays away.
  expect(sheet([front], [], [{ ...front, label: "A" }])).toEqual([]);
});

it("never loses an approved picture that each of them thought the other list still had", () => {
  const both = { sheet: [front], referenceAssetIds: ["old", "x"] };
  const replaced = { sheet: [{ ...front, assetId: "new" }], referenceAssetIds: ["old", "x"] };
  const tidied = { sheet: [front], referenceAssetIds: ["x"] };
  for (const [mine, theirs] of [[replaced, tidied], [tidied, replaced]] as const) {
    const { merged } = mergeCharacter(both, mine, theirs);
    expect(merged).toEqual({ sheet: [{ ...front, assetId: "new", candidateIds: ["old"] }], referenceAssetIds: ["x"] });
  }
  // The place itself is gone, so the pile keeps it.
  expect(mergeCharacter(both, { sheet: [], referenceAssetIds: ["old", "x"] }, tidied).merged).toEqual({ sheet: [], referenceAssetIds: ["x", "old"] });
});

it("merges every other list by what its things are called, and says when words went under", () => {
  const was = { catchphrases: ["Hey"], colors: [{ name: "Skin", hex: "#fff" }], outfits: [{ id: "o", name: "Robe", words: "Blue" }], proposals: [{ id: "p" }] };
  const mine = { catchphrases: ["Hey", "Mine"], colors: [{ name: "Skin", hex: "#111" }], outfits: [{ id: "o", name: "Robe", words: "Mine" }], proposals: [] };
  const theirs = { catchphrases: ["Theirs"], colors: [{ name: "Skin", hex: "#fff" }, { name: "Hair", hex: "#222" }], outfits: [{ id: "o", name: "Bathrobe", words: "Theirs" }], proposals: [{ id: "p" }, { id: "q" }] };
  const { merged, ties } = mergeCharacter(was, mine, theirs);
  expect(new Set(merged.catchphrases as string[])).toEqual(new Set(["Mine", "Theirs"]));
  expect(merged.colors).toEqual([{ name: "Skin", hex: "#111" }, { name: "Hair", hex: "#222" }]);
  expect(merged.outfits).toEqual([{ id: "o", name: "Bathrobe", words: "Mine" }]);
  expect(merged.proposals).toEqual([{ id: "q" }]);
  expect(ties).toEqual([{ mine: "Mine", theirs: "Theirs" }]);
});

it("mixes nothing up when two colors have no name yet", () => {
  const blank = [{ name: "", hex: "#1" }, { name: "", hex: "#2" }];
  expect(mergeCharacter({ colors: [] }, { colors: blank }, { colors: [{ name: "Hair", hex: "#3" }] }).merged.colors).toEqual(blank);
});

let studio: FakeStudio;
let database: string;
let offline: boolean;
const tabs: Store[] = [];
const WHO = "bruno";
const person: Character = { name: "Bruno", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["old", "s1", "b1"], likeness: "consented" };
const onServer = () => studio.entities.get(WHO)?.data as Character;
/** The other device, which already has everything the studio has. */
const elsewhere = (patch: Partial<Character>) =>
  studio.write({ label: "Elsewhere", ops: [{ op: "patch", id: WHO, baseRev: studio.entities.get(WHO)?.rev ?? 0, patch }] }, { type: "owner", name: "Director" });

async function open(): Promise<Store> {
  const line: Fetch = (path, init) => (offline ? Promise.reject(new TypeError("offline")) : studio.fetch(path, init));
  const store = await Store.open({ database, api: new Api(line), pauseMs: 20 });
  tabs.push(store);
  store.start();
  await vi.waitFor(() => expect(store.get("character", WHO)).toBeDefined());
  return store;
}

beforeEach(async () => {
  studio = new FakeStudio();
  database = `sheet-${newId()}`;
  offline = false;
  localStorage.clear();
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "character", id: WHO, projectId: null, data: person }] });
});
afterEach(() => {
  for (const store of tabs.splice(0)) store.close();
});

it("sends a sheet filled in offline without asking, words typed at the same time too", async () => {
  const store = await open();
  await store.saved();
  offline = true;
  store.change("Side", (tx) => tx.patch("character", WHO, { sheet: [place("s", "side", { assetId: "s1" })], referenceAssetIds: ["old", "b1"] }));
  store.edit("character", WHO, "mood", "Hopeful");
  await elsewhere({ sheet: [place("b", "back", { assetId: "b1" })], referenceAssetIds: ["old", "s1"], backstory: "Loud since birth." });
  offline = false;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(store.waitingCount).toBe(0));
  expect(onServer()).toMatchObject({ mood: "Hopeful", backstory: "Loud since birth.", referenceAssetIds: ["old"] });
  expect(new Set(onServer().sheet?.map(({ assetId }) => assetId))).toEqual(new Set(["s1", "b1"]));
  expect(store.get("character", WHO)?.data).toEqual(onServer());
});

it("sends a replaced picture along with a pile that lost it", async () => {
  await elsewhere({ sheet: [front] });
  const store = await open();
  await vi.waitFor(() => expect(store.get("character", WHO)?.data.sheet).toHaveLength(1));
  await store.saved();
  offline = true;
  store.change("Replace", (tx) => tx.patch("character", WHO, { sheet: [{ ...front, assetId: "s1" }] }));
  await elsewhere({ referenceAssetIds: ["s1", "b1"] });
  offline = false;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(store.waitingCount).toBe(0));
  expect(onServer().sheet).toEqual([{ ...front, assetId: "s1", candidateIds: ["old"] }]);
  expect(onServer().referenceAssetIds).toEqual(["s1", "b1"]);
});

it("still asks when both wrote in the same field", async () => {
  const store = await open();
  await store.saved();
  offline = true;
  store.edit("character", WHO, "mood", "Hopeful");
  store.change("Side", (tx) => tx.patch("character", WHO, { sheet: [place("s", "side", { assetId: "s1" })] }));
  await elsewhere({ mood: "Tired" });
  offline = false;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(store.heldEdit(WHO, "mood")).toBeDefined());
  expect(store.get("character", WHO)?.data.mood).toBe("Hopeful");
});

it("takes back a picture he approved and a catchphrase after the other device went on, and leaves theirs", async () => {
  const store = await open();
  store.change("Approve the front", (tx) => tx.patch("character", WHO, { sheet: [place("f", "front", { assetId: "s1" })], catchphrases: ["Mine"] }));
  await vi.waitFor(() => expect(store.waitingCount).toBe(0));
  const now = onServer();
  await elsewhere({ sheet: [...(now.sheet ?? []), place("b", "back", { assetId: "b1" })], catchphrases: ["Mine", "Theirs"] });
  await vi.waitFor(() => expect(store.get("character", WHO)?.data.catchphrases).toHaveLength(2));
  expect(store.undo()?.label).toBe("Approve the front");
  await vi.waitFor(() => expect(store.waitingCount).toBe(0));
  expect(onServer().catchphrases).toEqual(["Theirs"]);
  expect(onServer().sheet?.find(({ id }) => id === "b")?.assetId).toBe("b1");
  expect(onServer().sheet?.find(({ id }) => id === "f")?.assetId).not.toBe("s1");
  expect(store.get("character", WHO)?.data).toEqual(onServer());
  // No picture leaves the character.
  expect(JSON.stringify(onServer())).toContain("s1");
});
