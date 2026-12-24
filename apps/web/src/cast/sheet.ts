import type { DataOf } from "../protocol";

type Character = DataOf<"character">;
export type Place = NonNullable<Character["sheet"]>[number];
export type Feeling = NonNullable<Place["feeling"]>;
type Asset = DataOf<"asset">;
/** What a picture that moves changes. A picture off the sheet is still among the references. */
export type Moved = { sheet: Place[]; referenceAssetIds: string[] };

/** All the way round, in the order the turnaround shows them. */
export const VIEWS = ["front", "threeQuarter", "side", "back"] as const satisfies readonly Place["place"][];

export const FEELINGS = ["neutral", "happy", "sad", "angry", "surprised", "afraid"] as const satisfies readonly Feeling[];

const NAMES: Record<Place["place"] | Feeling, string> = {
  front: "Front",
  threeQuarter: "Three-quarter",
  side: "Side",
  back: "Back",
  face: "Another face",
  pose: "Pose",
  hands: "Hands",
  clip: "How they move",
  neutral: "Neutral",
  happy: "Happy",
  sad: "Sad",
  angry: "Angry",
  surprised: "Surprised",
  afraid: "Afraid",
};

/** Where a picture goes: a place that is there already, by its id, or one to make. */
export type Target = Pick<Place, "place" | "feeling" | "label" | "outfitId"> & { id?: string };

export const nameOf = ({ place, feeling, label }: Target): string => label || NAMES[feeling ?? place];

/** Whether there is only one of these. A sheet has any number of poses, hands and faces that he names himself. */
export const isOne = ({ place, feeling }: Target): boolean => place !== "pose" && place !== "hands" && (place !== "face" || feeling !== undefined);

/** A clip goes where they move, and a picture everywhere else. */
export const fits = ({ media }: Pick<Asset, "media">, { place }: Target): boolean => media === (place === "clip" ? "video" : "image");

const isView = ({ place }: Place) => VIEWS.some((view) => view === place);

/** Which outfit a place shows. None, the usual one and one that is gone all mean the usual one. */
function outfitOf({ outfitId }: Pick<Place, "outfitId">, { outfits = [], usualOutfitId }: Character): string | undefined {
  return outfitId === usualOutfitId || !outfits.some(({ id }) => id === outfitId) ? undefined : outfitId;
}

/** Their views in one outfit, all the way round. Without an outfit, the usual one. */
export const viewsOf = (character: Character, outfitId?: string): Place[] =>
  VIEWS.flatMap((view) => (character.sheet ?? []).find((each) => each.place === view && outfitOf(each, character) === outfitId) ?? []);

export const placesOf = ({ sheet = [] }: Character, ...kinds: Place["place"][]): Place[] => sheet.filter(({ place }) => kinds.includes(place));

/** The feelings that have no face yet. */
export const missingFeelings = (character: Character): Feeling[] => FEELINGS.filter((feeling) => !placesOf(character, "face").some((each) => each.feeling === feeling));

export const picturesIn = ({ assetId, candidateIds }: Pick<Place, "assetId" | "candidateIds">): string[] => [...(assetId ? [assetId] : []), ...candidateIds];

/** Pictures that are with the character and nowhere to be seen on the sheet. */
export function unplaced(character: Character): string[] {
  const { sheet = [], outfits = [] } = character;
  const views = [undefined, ...outfits.map(({ id }) => id)].flatMap((outfit) => viewsOf(character, outfit));
  const shown = new Set([...views, ...sheet.filter((each) => !isView(each))].flatMap(picturesIn));
  return character.referenceAssetIds.filter((id) => !shown.has(id));
}

const unique = (ids: readonly (string | undefined)[]): string[] => [...new Set(ids)].filter((id) => id !== undefined);

function findPlace(character: Character, target: Target): Place | undefined {
  const { sheet = [] } = character;
  if (target.id !== undefined) return sheet.find(({ id }) => id === target.id);
  if (!isOne(target)) return undefined;
  if (VIEWS.some((view) => view === target.place)) return viewsOf(character, outfitOf(target, character)).find(({ place }) => place === target.place);
  return sheet.find(({ place, feeling }) => place === target.place && feeling === target.feeling);
}

/** This picture is the approved one from now on. The one that was waits behind it. */
export const approve = (place: Place, assetId: string): Place => ({ ...place, assetId, candidateIds: unique([place.assetId, ...place.candidateIds]).filter((id) => id !== assetId) });

/**
 * Puts a picture in its place on the sheet. The one that was there waits behind it, and is never lost.
 * A photo of a real person can only wait. `newId` is for a place that has to be made.
 */
export function putIn(character: Character, target: Target, assetId: string, { newId, isPhoto }: { newId: () => string; isPhoto: boolean }): Moved {
  const { sheet = [], referenceAssetIds } = character;
  const known = findPlace(character, target);
  const { place: view, feeling, outfitId } = target;
  const place: Place = known ?? { id: newId(), place: view, ...(feeling && { feeling }), ...(outfitId && { outfitId }), candidateIds: [] };
  const filled: Place = isPhoto
    ? { ...place, candidateIds: unique([...place.candidateIds, place.assetId === assetId ? undefined : assetId]) }
    : approve(place, assetId);
  // A shot still takes its pictures from the references.
  return { sheet: known ? sheet.map((each) => (each === known ? filled : each)) : [...sheet, filled], referenceAssetIds: unique([...referenceAssetIds, assetId]) };
}

/** Takes one picture out of a place. It goes back to the pile, and a place with nothing in it goes too. */
export function takeOff(character: Character, placeId: string, assetId: string): Moved {
  const sheet = (character.sheet ?? []).flatMap((place): Place[] => {
    if (place.id !== placeId) return [place];
    const { assetId: approved, ...rest } = place;
    const left = { ...rest, ...(approved && approved !== assetId && { assetId: approved }), candidateIds: place.candidateIds.filter((id) => id !== assetId) };
    return picturesIn(left).length > 0 ? [left] : [];
  });
  return { sheet, referenceAssetIds: unique([...character.referenceAssetIds, assetId]) };
}

/** A photo of a real person is only ever there to compare with, so it stops being the approved picture. */
export const withPhoto = ({ sheet = [], recipes = [] }: Character, photoId: string): { sheet: Place[]; recipes: NonNullable<Character["recipes"]> } => ({
  sheet: sheet.map((place) => {
    const { assetId, ...rest } = place;
    return assetId === photoId ? { ...rest, candidateIds: unique([photoId, ...place.candidateIds]) } : place;
  }),
  recipes: recipes.map((recipe) => ({ ...recipe, referenceAssetIds: recipe.referenceAssetIds.filter((id) => id !== photoId) })),
});
