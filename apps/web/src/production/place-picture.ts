import { peopleHere } from "../cast/parts";
import { kitOf } from "../kit/kit-of";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";
import { emptySetPrompt } from "./prompt";

type Place = EntityOf<"set">;

const isPicture = (store: Reader, id: string | undefined): id is string => {
  const asset = store.get("asset", id)?.data;
  return asset?.media === "image" && !asset.photoOfPerson && asset.rights !== "blocked";
};

/** More would drown out who and where. */
export const MOST_LOOK_PICTURES = 4;
/** The close-ups on the kit of a film that say how everybody and everything in it is made. */
export function lookPictures(store: Reader, projectId: string | null): string[] {
  return kitOf(store, store.get("project", projectId)?.data).lookAssetIds.filter((id) => isPicture(store, id)).slice(0, MOST_LOOK_PICTURES);
}

/** Whether an empty set was drawn with these close-ups. Its words only say how many there were. */
export const hasCloseUps = (empty: EntityOf<"asset"> | undefined, closeUps: readonly string[]): boolean => closeUps.every((id) => empty?.data.madeFrom?.includes(id));

/** His own picture of a place, or a drawn one he said yes to. It counts whatever the words say. */
export const ownPicture = (store: Reader, { data }: Place): string | undefined => data.referenceAssetIds.find((id) => isPicture(store, id));

/**
 * Where somebody sits or stands, without saying who. The room needs a chair for everybody, and a name would put
 * them in it. When two only swap chairs, the room stays as it is.
 */
export function seatsIn(store: Reader, { projectId, data: { seating = "" } }: Place): string {
  const names = peopleHere(store, projectId).map(({ data }) => data.name.trim()).filter(Boolean);
  const all = names.toSorted((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (all.length === 0) return seating.trim();
  return seating.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:the )?(?:${all.join("|")})(?![\\p{L}\\p{N}])`, "giu"), "").replace(/\s+/g, " ").replace(/ ([,.;])/g, "$1").trim();
}

/** The words the place is drawn from with nobody in it. They change with the look of the film. */
export function emptySetWords(store: Reader, place: Place): string {
  return emptySetPrompt(kitOf(store, store.get("project", place.projectId)?.data).look, place.data, seatsIn(store, place), lookPictures(store, place.projectId).length);
}

/** The picture that says what a place looks like: his own, or else the one ALM drew of it from the words it has now. */
export function placePicture(store: Reader, place: Place): string | undefined {
  const { emptyAssetId, emptyFrom } = place.data;
  const isOfNow = emptyFrom === emptySetWords(store, place) && hasCloseUps(store.get("asset", emptyAssetId), lookPictures(store, place.projectId));
  return ownPicture(store, place) ?? (isPicture(store, emptyAssetId) && isOfNow ? emptyAssetId : undefined);
}

/** The file to see behind a scene that has no picture yet: the place it is in. */
export function placeBehind(store: Reader, { data: { setId } }: EntityOf<"scene">): string | undefined {
  const place = store.get("set", setId);
  const file = place && store.get("asset", placePicture(store, place))?.data;
  return file && (file.derived.proxy ?? file.sha256);
}

/** Whether ALM may draw this place with nobody in it. One of the studio is in films that look different. */
export const canBeDrawnEmpty = ({ projectId, data }: Place): boolean => projectId !== null && data.category === "location" && data.name.trim() !== "" && `${data.description}${data.notes}`.trim() !== "";
