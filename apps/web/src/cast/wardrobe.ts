import type { DataOf } from "../protocol";
import { type Moved, picturesIn, VIEWS } from "./sheet";

type Character = DataOf<"character">;
type Outfit = NonNullable<Character["outfits"]>[number];
type Wardrobe = Pick<Moved, "sheet"> & { outfits: Outfit[] };

export const usualOutfit = ({ outfits = [], usualOutfitId }: Character): Outfit | undefined => outfits.find(({ id }) => id === usualOutfitId);

/**
 * Makes another outfit the usual one. Pictures that named no outfit showed the old one, so they are
 * told so first, and it gets a name when it had none.
 */
export function makeUsual(character: Character, outfitId: string, newId: () => string): Wardrobe & { usualOutfitId: string } {
  const { sheet = [], outfits = [], wardrobe } = character;
  const known = usualOutfit(character);
  const isWorn = ({ place, outfitId: worn }: (typeof sheet)[number]) => VIEWS.some((view) => view === place) && !outfits.some(({ id }) => id === worn);
  const hasPictures = sheet.some(isWorn);
  const old = known ?? { id: newId(), name: "Before", words: wardrobe };
  return {
    sheet: sheet.map((place) => (isWorn(place) ? { ...place, outfitId: old.id } : place)),
    outfits: known || !(hasPictures || wardrobe) ? outfits : [old, ...outfits],
    usualOutfitId: outfitId,
  };
}

/** Without an outfit. Its pictures go back to the pile. */
export function withoutOutfit({ sheet = [], outfits = [], referenceAssetIds }: Character, outfitId: string): Wardrobe & Moved {
  const gone = sheet.filter((place) => place.outfitId === outfitId);
  return {
    sheet: sheet.filter((place) => !gone.includes(place)),
    outfits: outfits.filter(({ id }) => id !== outfitId),
    referenceAssetIds: [...new Set([...referenceAssetIds, ...gone.flatMap(picturesIn)])],
  };
}
