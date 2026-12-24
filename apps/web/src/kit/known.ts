import { frontFor } from "../cast/for-shot";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";
import { type Kit, kitOf } from "./kit-of";

type Character = EntityOf<"character">;

/** Somebody ALM already knows, and the picture of them that shows how everybody in a workspace is made. */
export type Known = { person: Character; assetId: string; isInvented: boolean };

/**
 * Words alone make somebody new a live actor. So whoever has no picture yet learns how things are made from one
 * whole picture of somebody of the workspace: of its cast first, and then of those who play in its films. `projectId` is the film
 * this is for: people who belong to another film stay there, and other workspaces are made another way. `but` is the
 * person this is for. It is their approved front, or else a picture they came to ALM with, and never a photo.
 * Whatever is made from somebody whose parody isn't cleared can't go public, so they are no example.
 */
export function knownIn(store: Reader, { workspaceId, castIds }: Pick<Kit, "workspaceId" | "castIds">, projectId: string | null, but?: string): Known | undefined {
  const isOurs = (film: EntityOf<"project">) => film.id === projectId || (workspaceId !== undefined && kitOf(store, film.data).workspaceId === workspaceId);
  const films = new Set(store.list("project").filter(isOurs).map(({ id }) => id));
  const isHere = ({ projectId: film }: { projectId: string | null }) => film !== null && films.has(film);
  const plays = new Set([...store.list("beat").filter(isHere).map(({ data }) => data.characterId), ...store.list("shot").filter(isHere).flatMap(({ data }) => data.characterIds)]);
  const cast = castIds.flatMap((id) => store.get("character", id) ?? []);
  const all = [...cast, ...store.list("character").filter(({ id }) => plays.has(id) && !castIds.includes(id))];
  const known = all.filter(({ id, projectId: film, data }) => id !== but && (film === null || film === projectId) && data.likeness !== "blocked" && data.likeness !== "parodyPending" && data.stage !== "mockup").flatMap((person): Known[] => {
    const assetId = frontFor(store, person, workspaceId) ?? person.data.referenceAssetIds.find((id) => {
      const asset = store.get("asset", id)?.data;
      return asset?.media === "image" && asset.origin === "import" && !asset.photoOfPerson && asset.rights !== "blocked";
    });
    return assetId ? [{ person, assetId, isInvented: person.data.likeness === "fictional" }] : [];
  });
  return known.find(({ isInvented }) => isInvented) ?? known[0];
}

/** What such a picture is there for, and that everything else in it is not. `who` is the one being drawn, as "Merle". */
export const knownWords = (picture: number, who: string): string =>
  `Picture ${picture} is somebody else from the same film. Take only from it how everybody in this film is made: the material, how large the head is, and the way eyes, lids, noses, hands and fingers are shaped. How large and how round the eyes are and how far they stand out comes from there too, also where the words about the look or about the person sound like a real human being. ${who} is another person, so take nobody's face, color, hair, clothes, place or light from it, and none of its letters, logos or signs.`;
