import { frontFor } from "../cast/for-shot";
import { kitOf } from "../kit/kit-of";
import type { DataOf, EntityOf } from "../protocol";
import type { Reader } from "../store/reader";

const VIEWS = ["front", "threeQuarter", "side", "back"] as const;

/** Every view of them that he approved, in any of their looks. */
export const approvedViews = (one: DataOf<"character">): string[] =>
  [one, ...(one.looks ?? [])].flatMap(({ sheet = [] }) => VIEWS.flatMap((view) => sheet.flatMap(({ place, assetId }) => (place === view && assetId ? [assetId] : []))));

/**
 * The picture that says what somebody looks like in a film: the front the director approved, in the look made for the film's
 * workspace, or else the first one they came to ALM with. One he uploaded may be a photo of somebody, so it needs
 * a place on the sheet.
 */
export function lookOf(store: Reader, one: EntityOf<"character">, projectId: string | null): string | undefined {
  const isPicture = (id: string): boolean => {
    const asset = store.get("asset", id)?.data;
    return asset?.media === "image" && asset.origin === "import" && !asset.photoOfPerson;
  };
  return frontFor(store, one, kitOf(store, store.get("project", projectId)?.data).workspaceId) ?? one.data.referenceAssetIds.find(isPicture);
}

/**
 * What a free drawing of somebody is made from: the picture above, or until there is one his own picture on
 * their page, also a photo of them. Once they have a front, a scene never gets the photo it was made from.
 * The studio has the same rule in `drawing.rs`.
 */
export function pictureToDraw(store: Reader, one: EntityOf<"character">, projectId: string | null): string | undefined {
  const hasFront = [one.data, ...(one.data.looks ?? [])].some(({ sheet }) => sheet?.some(({ place, assetId }) => place === "front" && assetId !== undefined));
  return lookOf(store, one, projectId) ?? (hasFront ? undefined : one.data.referenceAssetIds.find((id) => store.get("asset", id)?.data.media === "image"));
}
