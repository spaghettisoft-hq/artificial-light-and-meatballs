// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DataOf, Entity, EntityOf, Kind } from "../protocol";
import type { Reader } from "../store/reader";
import { frontFor } from "./for-shot";
import type { Place } from "./sheet";

type Character = DataOf<"character">;
const place = (view: Place["place"], assetId: string, extra: Partial<Place> = {}): Place => ({ id: assetId, place: view, assetId, candidateIds: [], ...extra });
const sheet = [
  place("front", "front"), place("side", "side"), place("back", "back"),
  place("face", "calm", { feeling: "neutral" }), place("face", "furious", { feeling: "angry" }),
  place("front", "robe-front", { outfitId: "robe" }),
  { id: "sad", place: "face", feeling: "sad", candidateIds: ["not approved"] } satisfies Place,
];
const someone = (extra: Partial<Character> = {}): Character => ({ name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", sheet, outfits: [{ id: "coat", name: "", words: "" }, { id: "robe", name: "", words: "" }], usualOutfitId: "coat", ...extra });
const person = (data: Character, id = "gail") => ({ id, kind: "character", projectId: null, rev: 1, deleted: false, data }) as unknown as EntityOf<"character">;

/** A studio with one person in it, where every picture is one, unless it is named here. */
function studio(data: Character, photos: readonly string[] = []): Reader {
  const all: Record<string, Entity> = { gail: person(data) as Entity };
  const asset = (id: string) => ({ id, kind: "asset", data: { media: "image", rights: "cleared", ...(photos.includes(id) && { photoOfPerson: true }) } }) as unknown as Entity;
  return {
    get: <K extends Kind>(kind: K, id: string | null | undefined) => (id ? (kind === "asset" ? asset(id) : all[id]) : undefined) as EntityOf<K> | undefined,
    list: <K extends Kind>(kind: K) => Object.values(all).filter((one) => one.kind === kind) as EntityOf<K>[],
  };
}
const sent = (data = someone(), { outfitId, workspaceId, photos }: { outfitId?: string; workspaceId?: string; photos?: string[] } = {}) => frontFor(studio(data, photos), person(data), workspaceId, outfitId);

describe("the picture of somebody that goes along with a scene", () => {
  it("is their front, in what the scene says they wear, or else the usual one", () => {
    expect(sent()).toBe("front");
    expect(sent(someone(), { outfitId: "robe" })).toBe("robe-front");
    // One that isn't drawn yet, and one that is gone.
    expect(sent(someone({ outfits: [...(someone().outfits ?? []), { id: "suit", name: "", words: "" }] }), { outfitId: "suit" })).toBe("front");
    expect(sent(someone(), { outfitId: "sold" })).toBe("front");
  });

  it("is never a photo, or a picture he hasn't approved", () => {
    expect(sent(someone(), { photos: ["front"] })).toBe("side");
    expect(sent(someone({ sheet: [{ id: "f", place: "front", candidateIds: ["new"] }] }))).toBeUndefined();
  });

  it("is from the look made for the workspace, or else the first", () => {
    const data = someone({ looks: [{ id: "clay", name: "Clay", productId: "memes", sheet: [place("front", "clay-front")] }] });
    expect(sent(data, { workspaceId: "memes" })).toBe("clay-front");
    expect(sent(data, { workspaceId: "radio" })).toBe("front");
  });
});
