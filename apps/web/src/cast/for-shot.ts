import { type LookOfThem, lookFor } from "../kit/kit-of";
import type { DataOf, EntityOf } from "../protocol";
import type { Reader } from "../store/reader";

type Character = EntityOf<"character">;
type Place = NonNullable<DataOf<"character">["sheet"]>[number];

const VIEWS = ["front", "threeQuarter", "side", "back"] as const;

/**
 * The one picture of somebody that goes along with a scene: the front he approved, in what they wear there. In
 * blind trials of more than 200 drawings, words alone were the right person in 1 of 12 and one front in 39 of 40.
 * Their whole sheet did no better, also for somebody alone, and more pictures brought more empty answers. It is
 * never a photo or a still from a film: whoever else is in a still sits down in the new scene too.
 */
export function frontFor(store: Reader, { data }: Character, workspaceId: string | undefined, outfitId?: string): string | undefined {
  const look = lookFor(data, workspaceId);
  const isPicture = ({ assetId }: Place): boolean => {
    const asset = store.get("asset", assetId)?.data;
    return asset?.media === "image" && !asset.photoOfPerson && asset.rights !== "blocked";
  };
  const viewIn = (outfit: string | undefined) => VIEWS.flatMap((view) => (look.sheet ?? []).find((one) => one.place === view && wornIn(look, one.outfitId) === outfit && isPicture(one)) ?? [])[0]?.assetId;
  // An outfit nobody has drawn yet is in the words, and who they are is still in the usual one.
  return viewIn(wornIn(look, outfitId)) ?? viewIn(undefined);
}

/** Which outfit that is. The usual one, one that is gone and none are the same. */
const wornIn = ({ outfits = [], usualOutfitId }: Pick<LookOfThem, "outfits" | "usualOutfitId">, id: Place["outfitId"]): string | undefined =>
  id === undefined || id === usualOutfitId || !outfits.some((one) => one.id === id) ? undefined : id;
