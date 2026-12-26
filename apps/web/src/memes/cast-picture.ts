import { frontFor } from "../cast/for-shot";
import { kitOf, lookFor } from "../kit/kit-of";
import { isPrivate } from "../splicey/private";
import type { Store } from "../store";

/**
 * The picture of somebody in the cast that a meme starts from, or a sentence that says why there is none: the front
 * the director approved, any other drawing on their sheet, or what they came to ALM with. A photo of a real person is
 * never taken by itself, because the writers outside see what a meme is about. For the same reason a private drawing
 * only goes into a private meme.
 */
export function pictureOfThem(store: Store, projectId: string, characterId: string): { id: string; name: string } | { why: string } {
  const person = store.get("character", characterId);
  if (!person) return { why: "They aren’t in the cast any more." };
  const name = person.data.name || "Somebody without a name";
  if (person.data.likeness === "blocked") return { why: `${name} is blocked, so they can’t be in a meme.` };
  const project = store.get("project", projectId)?.data;
  const { workspaceId } = kitOf(store, project);
  const isUsable = (id: string | undefined): id is string => {
    const asset = store.get("asset", id)?.data;
    return asset?.media === "image" && !asset.photoOfPerson && asset.rights !== "blocked";
  };
  // Hands alone are nobody.
  const sheets = [lookFor(person.data, workspaceId), person.data].flatMap(({ sheet = [] }) => sheet.flatMap(({ place, assetId }) => (place === "hands" ? [] : [assetId])));
  const drawings = [frontFor(store, person, workspaceId), ...sheets, ...person.data.referenceAssetIds].filter(isUsable);
  const id = isPrivate(store, projectId) ? drawings[0] : drawings.find((each) => !isPrivate(store, each));
  if (id) return { id, name };
  return drawings.length > 0 ? { why: `${name} has only Private drawings, and this meme isn’t Private, so it can’t use them.` } : { why: `${name} has no drawing yet that a meme can use. Approve one on their page in the cast first.` };
}
