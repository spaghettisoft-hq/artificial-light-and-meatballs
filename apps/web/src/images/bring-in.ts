import { sourcesIn } from "../film";
import { settled, type Store } from "../store";
import { grabStill } from "./grab-frame";
import { ownCopy } from "./own-copy";
import type { FrameFacts } from "./PictureSource";

/** What a file from somewhere else becomes in a project: an asset, or a new file to add. */
type Brought = { id: string } | { file: File; facts: FrameFacts };

/**
 * Brings a file into an image or a meme. A picture that was the picture of a scene answers for everybody in it,
 * in whichever film, as it does when it is taken out of that film. `known` is that, when a film just gave it.
 *
 * The studio keeps one record for bytes that every project may use, and one film must not hold those back
 * everywhere. So such a picture becomes a new file. Null when it couldn't be done, and then he has been told.
 *
 * A null `projectId` is for something in no project, such as a product's kit.
 */
export async function bringIn(store: Store, projectId: string | null, id: string, known?: readonly string[]): Promise<Brought | null> {
  const asset = store.get("asset", id);
  if (!asset) return null;
  if (asset.projectId === projectId) return { id };
  // The studio follows a clip to its shot and everybody in it by itself. Only a scene's picture has no such link.
  const isPicture = asset.data.media === "image";
  if (!known && isPicture) {
    // Every film comes to this device by itself. Until they are here, nobody can say which ones show it.
    const isHere = () => store.list("project").every((project) => store.hasProject(project.id));
    if (!isHere()) await settled(store, isHere);
    if (!isHere()) {
      store.say("Your projects are still on their way to this device, and one of them may show that picture. Try again in a moment.");
      return null;
    }
  }
  const sources = known ?? (isPicture ? scenesWith(store, id) : []);
  const { sha256, rights, silentOnly } = asset.data;
  const isEverybodys = store.list("asset").some((each) => !each.projectId && each.data.sha256 === sha256);
  if (sources.length === 0 || !isEverybodys) {
    const own = await ownCopy(store, projectId, id, sources);
    return own ? { id: own } : null;
  }
  try {
    return { file: await grabStill(asset), facts: { rights, silentOnly, madeFrom: [id, ...sources] } };
  } catch (error) {
    store.say(error instanceof Error ? error.message : "That picture didn’t come out. Try again.");
    return null;
  }
}

/** The scenes that show this picture, in every film, with their lines, their shots and everybody in them. */
function scenesWith(store: Store, id: string): string[] {
  const scenes = store.list("scene").flatMap((scene) => (scene.data.frameAssetId === id ? [scene.id] : []));
  const lines = store.list("beat").flatMap(({ data }) => (data.frameAssetId === id ? [data.sceneId] : []));
  const cuts = store.list("cut").flatMap(({ data }) => data.sections.flatMap((one) => (one.type === "still" && one.assetId === id && one.sceneId ? [one.sceneId] : [])));
  const found = new Set([...scenes, ...lines, ...cuts]);
  return found.size === 0 ? [] : sourcesIn([...store.list("scene"), ...store.list("beat"), ...store.list("shot")], found);
}
