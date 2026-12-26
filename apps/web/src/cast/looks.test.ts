// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DataOf } from "../protocol";
import { inLook, patchInLook } from "./looks";

type Character = DataOf<"character">;
const front = (assetId: string) => ({ id: assetId, place: "front" as const, assetId, candidateIds: [] });
const someone = (extra: Partial<Character>): Character => ({ name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", sheet: [front("front")], outfits: [{ id: "coat", name: "", words: "" }], ...extra });

describe("a look", () => {
  const data = someone({ backstory: "Loud since birth.", looks: [{ id: "clay", name: "Clay", sheet: [front("clay-front")] }] });

  it("is the same person with pictures and clothes of its own", () => {
    const seen = inLook(data, "clay");
    expect([seen.backstory, seen.sheet?.map(({ assetId }) => assetId), seen.outfits]).toEqual(["Loud since birth.", ["clay-front"], undefined]);
    expect(inLook(data, "gone")).toBe(data);
  });

  it("keeps its changes to itself, and what is said of the person with the person", () => {
    const patch = patchInLook(data, "clay", { sheet: [], referenceAssetIds: ["a"] });
    expect(patch).toEqual({ referenceAssetIds: ["a"], looks: [{ id: "clay", name: "Clay", sheet: [] }] });
    expect(patchInLook(data, undefined, { sheet: [] })).toEqual({ sheet: [] });
  });
});
