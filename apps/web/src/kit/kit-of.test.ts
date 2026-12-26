// @vitest-environment node
import { expect, it } from "vitest";
import { type DataOf, type Entity, type EntityOf, type Kind } from "../protocol";
import { kitOf, kitOfCampaign, lookFor, type Shelf } from "./kit-of";

const envelope = { projectId: null, rev: 1, deleted: false, updatedAt: "2026-12-23T00:00:00Z", updatedBy: { type: "owner", name: "Director" } } as const;
const blank: DataOf<"brand"> = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
const film: DataOf<"project"> = { type: "commercial", title: "The Talk Show", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false };

function shelf(...things: Entity[]): Shelf {
  const list = <K extends Kind>(kind: K) => things.filter((one): one is EntityOf<K> & Entity => one.kind === kind);
  return { list, get: (kind, id) => list(kind).find((one) => one.id === id) };
}
const brand = (id: string, data: Partial<DataOf<"brand">>): Entity => ({ ...envelope, id, kind: "brand", data: { ...blank, ...data } });
const campaign = (id: string, data: Partial<DataOf<"campaign">>): EntityOf<"campaign"> => ({ ...envelope, id, kind: "campaign", data: { name: id, productId: "wt", ...data } });

const wt = brand("wt", { look: "Wool felt.", humor: "Dry.", voice: "Short.", endCards: [{ text: "Over." }], castIds: ["gail"], tone: { rating: "PG", swearing: "none", never: ["Smoking"] } });

it("takes each value from the nearest layer that says one, and says which", () => {
  const regulars = campaign("regulars", { look: "At night.", humor: " ", tone: { rating: "R" }, castIds: [], taglines: ["Say it."] });
  const kit = kitOf(shelf(wt, regulars), { ...film, brandId: "wt", campaignId: "regulars" });
  expect(kit).toMatchObject({
    workspaceId: "wt", name: "Whistle-Stop", look: "Wool felt.\nAt night.", humor: "Dry.", voice: "Short.", taglines: ["Say it."],
    castIds: ["gail"], tone: { rating: "R", swearing: "none", never: ["Smoking"] }, outro: { text: "Over." }, placeIds: [],
  });
  expect(kit.from).toEqual({
    name: "workspace", look: "campaign", humor: "workspace", voice: "workspace", taglines: "campaign", castIds: "workspace", outro: "workspace",
    "tone.rating": "campaign", "tone.swearing": "workspace", "tone.never": "workspace",
  });
  expect(kitOfCampaign(shelf(wt, regulars), "wt", regulars).look).toBe(kit.look);
  expect(kitOfCampaign(shelf(wt), "wt").from.look).toBe("workspace");
});

it("keeps the kit version a film is made with, and new work gets the newest", () => {
  const all = shelf(wt, brand("wt2", { version: 2, productId: "wt", look: "Clay." }));
  expect(kitOf(all, { ...film, brandId: "wt" }).look).toBe("Wool felt.");
  expect(kitOf(all, { ...film, productId: "wt" })).toMatchObject({ look: "Clay.", workspaceId: "wt" });
});

it("counts a campaign of another workspace as none, and takes a film's own look only when no kit has one", () => {
  const theirs = campaign("grandma", { productId: "private", humor: "Warm." });
  expect(kitOf(shelf(wt, theirs), { ...film, brandId: "wt", campaignId: "grandma", look: "Mine." })).toMatchObject({ humor: "Dry.", look: "Wool felt." });
  const alone = kitOf(shelf(), { ...film, look: "Mine." });
  expect([alone.look, alone.from]).toEqual(["Mine.", { look: "project" }]);
  expect(kitOf(shelf(), undefined)).toMatchObject({ look: "", castIds: [], tone: {}, from: {} });
});

it("takes the look made for the workspace, or else the first", () => {
  const andrew: DataOf<"character"> = {
    name: "Andrew", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "consented",
    sheet: [], looks: [{ id: "drawn", name: "Drawn", productId: "private", sheet: [{ id: "f", place: "front", assetId: "a", candidateIds: [] }] }],
  };
  expect(lookFor(andrew, "private")).toMatchObject({ id: "drawn" });
  expect(lookFor(andrew, "wt").sheet).toEqual([]);
});
