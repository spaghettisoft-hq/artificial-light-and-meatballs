// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DataOf } from "../protocol";
import { colorAt } from "./ColorFinder";
import { readHeight } from "./height";
import { characterWords, promptText } from "./prompt";
import { missingFeelings, nameOf, type Place, putIn, takeOff, unplaced, viewsOf, withPhoto } from "./sheet";
import { suggest } from "./suggest";
import { makeUsual, withoutOutfit } from "./wardrobe";

type Character = DataOf<"character">;
let made = 0;
const newId = () => `new-${(made += 1)}`;
const how = { newId, isPhoto: false };
const place = (id: string, view: Place["place"], extra: Partial<Place> = {}): Place => ({ id, place: view, candidateIds: [], ...extra });
const someone = (extra: Partial<Character> = {}): Character => ({ name: "Margo", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...extra });
const inPlaces = ({ sheet }: Pick<Character, "sheet">) => (sheet ?? []).map((each) => [nameOf(each), each.assetId, each.candidateIds]);

describe("putting a picture in its place", () => {
  it("keeps the one that was there, behind it", () => {
    const margo = someone({ sheet: [place("f", "front", { assetId: "old", candidateIds: ["new", "try"] })], referenceAssetIds: ["old"] });
    const { sheet, referenceAssetIds } = putIn(margo, { place: "front" }, "new", how);
    expect(sheet).toEqual([place("f", "front", { assetId: "new", candidateIds: ["old", "try"] })]);
    // A shot takes its pictures from the references until it reads the sheet.
    expect(referenceAssetIds).toEqual(["old", "new"]);
    // Putting back what is there already changes nothing.
    expect(putIn({ ...margo, sheet }, { place: "front" }, "new", how).sheet).toEqual(sheet);
  });

  it("lets a photo of a real person only wait", () => {
    const margo = someone({ sheet: [place("f", "front", { assetId: "drawn" })] });
    expect(inPlaces(putIn(margo, { place: "front" }, "photo", { newId, isPhoto: true }))).toEqual([["Front", "drawn", ["photo"]]]);
    expect(inPlaces(putIn(margo, { place: "side" }, "photo", { newId, isPhoto: true }))[1]).toEqual(["Side", undefined, ["photo"]]);
    // One that is marked later stops being the approved one, and is still there.
    const marked = withPhoto({ ...margo, recipes: [{ id: "r", provider: "", model: "", words: "", params: {}, referenceAssetIds: ["drawn", "b"] }] }, "drawn");
    expect(inPlaces(marked)).toEqual([["Front", undefined, ["drawn"]]]);
    expect(marked.recipes[0]?.referenceAssetIds).toEqual(["b"]);
  });

  it("has one face for each feeling, and as many poses as he likes", () => {
    let margo = someone();
    for (const [view, feeling, id] of [["face", "sad", "a"], ["face", "sad", "b"], ["pose", undefined, "c"], ["pose", undefined, "d"], ["face", undefined, "e"], ["face", undefined, "f"]] as const) {
      margo = { ...margo, ...putIn(margo, { place: view, ...(feeling && { feeling }) }, id, how) };
    }
    expect(inPlaces(margo)).toEqual([["Sad", "b", ["a"]], ["Pose", "c", []], ["Pose", "d", []], ["Another face", "e", []], ["Another face", "f", []]]);
    expect(missingFeelings(margo)).toEqual(["neutral", "happy", "angry", "surprised", "afraid"]);
  });

  it("gives a picture that is taken off back to the pile", () => {
    const margo = someone({ sheet: [place("f", "front", { assetId: "a", candidateIds: ["b"] })] });
    const once = { ...margo, ...takeOff(margo, "f", "a") };
    expect(inPlaces(once)).toEqual([["Front", undefined, ["b"]]]);
    expect(unplaced(once)).toEqual(["a"]);
    const twice = { ...once, ...takeOff(once, "f", "b") };
    expect(twice.sheet).toEqual([]);
    expect(unplaced(twice)).toEqual(["a", "b"]);
  });
});

describe("outfits", () => {
  const coat = { id: "coat", name: "Raincoat", words: "Yellow" };
  const robe = { id: "robe", name: "Bathrobe", words: "Blue" };
  const margo = someone({
    outfits: [coat, robe],
    usualOutfitId: "coat",
    sheet: [place("a", "front", { assetId: "1" }), place("b", "side", { assetId: "2", outfitId: "coat" }), place("c", "front", { assetId: "3", outfitId: "robe" })],
    referenceAssetIds: ["1", "2", "3"],
  });

  it("shows pictures that name no outfit as the usual one", () => {
    expect(viewsOf(margo).map(({ id }) => id)).toEqual(["a", "b"]);
    expect(viewsOf(margo, "robe").map(({ id }) => id)).toEqual(["c"]);
    // A picture of the usual outfit goes where that one is, whichever way it is said.
    expect(putIn(margo, { place: "side" }, "9", how).sheet.find(({ id }) => id === "b")?.assetId).toBe("9");
  });

  it("changes the usual one, and the old one keeps its pictures", () => {
    const next = { ...margo, ...makeUsual(margo, "robe", newId) };
    expect(viewsOf(next).map(({ id }) => id)).toEqual(["c"]);
    expect(viewsOf(next, "coat").map(({ id }) => id)).toEqual(["a", "b"]);
  });

  it("names what they wore before there were outfits", () => {
    const old = someone({ wardrobe: "Navy jumper", outfits: [robe], sheet: [place("a", "front", { assetId: "1" })] });
    const next = { ...old, ...makeUsual(old, "robe", () => "before") };
    expect(next.outfits).toEqual([{ id: "before", name: "Before", words: "Navy jumper" }, robe]);
    expect(viewsOf(next, "before").map(({ id }) => id)).toEqual(["a"]);
    // There was nothing to keep, so there is nothing to name.
    expect(makeUsual(someone({ outfits: [robe] }), "robe", newId).outfits).toEqual([robe]);
  });

  it("gives the pictures of one he takes out back to the pile", () => {
    const next = { ...margo, ...withoutOutfit({ ...margo, referenceAssetIds: ["1"] }, "robe") };
    expect(next.outfits).toEqual([coat]);
    expect(unplaced(next)).toEqual(["3"]);
  });

  it("never hides a picture of an outfit that is gone from both the sheet and the pile", () => {
    // Another device took the outfit away while this one gave it a picture.
    const torn = { ...margo, outfits: [coat] };
    expect([...viewsOf(torn).map(({ assetId }) => assetId), ...unplaced(torn)].toSorted()).toEqual(["1", "2", "3"]);
  });

  it("puts what they usually wear in every prompt", () => {
    expect(promptText(characterWords({ ...margo, wardrobe: "Navy jumper" }))).toBe("Margo. Wears: Yellow.");
    expect(promptText(characterWords(someone({ wardrobe: "Navy jumper" })))).toBe("Margo. Wears: Navy jumper.");
  });
});

it("guesses a place from a name, and says nothing when the name says nothing", () => {
  const asset = { media: "image", tags: [], width: 1600, height: 900 } as unknown as DataOf<"asset">;
  const guess = (name: string, extra: Partial<DataOf<"asset">> = {}) => suggest({ ...asset, name, ...extra });
  expect(guess("percy-3-4_view.png")).toEqual({ place: "threeQuarter" });
  expect(guess("Percy profile.jpg")).toEqual({ place: "side" });
  expect(guess("Percy laughing.jpg")).toEqual({ place: "face", feeling: "happy" });
  expect(guess("IMG 2041.jpg")).toBeNull();
  expect(guess("IMG 2041.jpg", { tags: ["angry"] })).toEqual({ place: "face", feeling: "angry" });
  // “Backstage” is no back, and “inside” is no side.
  expect(guess("backstage inside.jpg")).toBeNull();
  expect(guess("Percy front.jpg", { photoOfPerson: true })).toBeNull();
  expect(guess("walk.mp4", { media: "video" })).toEqual({ place: "clip" });
});

it("reads a height as people write one", () => {
  expect(["168", "168 cm", "1.68 m", "1,68", "5'6\"", "5’6", "5 ft 6 in", "6ft", "tall", "0"].map(readHeight)).toEqual([168, 168, 168, 168, 168, 168, 168, 183, null, null]);
});

it("takes the color around a spot, also in a corner", () => {
  const data = new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 255]);
  expect(colorAt({ data, width: 4, height: 1 }, { x: 0, y: 0 })).toBe("#ff0000");
  expect(colorAt({ data, width: 4, height: 1 }, { x: 0.999, y: 0.999 })).toBe("#0000ff");
});
