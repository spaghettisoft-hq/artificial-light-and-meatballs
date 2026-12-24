// What ALM offers for a workspace's book, and what a campaign's one sentence becomes.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { DataOf } from "../../web/src/protocol/index.ts";
import { type Answer, draftForBrand, draftForCampaign } from "../src/kits/draft.ts";

const brand = (more: Partial<DataOf<"brand">> = {}): DataOf<"brand"> => ({ name: "Radio", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more });
const made: Answer = { look: " Wool felt. ", voice: "Dry.", humor: "", serious: "When she cries.", taglines: ["Tune in.", "Tune in.", "", "Stay.", "Go.", "Far."], rating: "PG", swearing: "none", never: ["Smoking", " "], bannedWords: ["over"], colors: [{ name: "Red", hex: "#cc0000" }, { name: "Nonsense", hex: "red" }] };

it("offers only what the book doesn't say, and never writes over a word of his", () => {
  const draft = draftForBrand(brand({ voice: "Warm.", tone: { rating: "R" }, colors: [{ name: "Blue", hex: "#0000FF" }] }), made, ["gail"]);
  assert.deepEqual(draft, { look: "Wool felt.", serious: "When she cries.", taglines: ["Tune in.", "Stay.", "Go."], bannedWords: ["over"], castIds: ["gail"], tone: { rating: "R", swearing: "none", never: ["Smoking"] } });
});

it("offers nothing where there is nothing to say", () => {
  const nothing: Answer = { look: "", voice: " ", humor: "", serious: "", taglines: [], rating: "", swearing: "", never: [], bannedWords: [], colors: [] };
  assert.deepEqual(draftForBrand(brand(), nothing, []), {});
  assert.deepEqual(draftForCampaign({ name: "Summer", productId: "radio" }, nothing), {});
});

it("fills in a campaign beside what he wrote in it, and leaves the brand's own pages alone", () => {
  const draft = draftForCampaign({ name: "Grandma", productId: "radio", look: "Candles.", tone: { rating: "G" } }, made);
  assert.deepEqual(draft, { voice: "Dry.", serious: "When she cries.", taglines: ["Tune in.", "Stay.", "Go."], tone: { rating: "G", swearing: "none", never: ["Smoking"] } });
});
