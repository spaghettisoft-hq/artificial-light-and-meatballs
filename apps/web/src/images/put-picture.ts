import type { Store } from "../store";
import { pictureUrlOf } from "./Artwork";
import { measure } from "./look";
import { cropFor } from "./options";
import { editVersion } from "./versions";

/**
 * Puts a stored picture on a version. It is measured first, so the words read on it from the start. An
 * upload calls this when its file has arrived, which may be after a reload and with another page open.
 */
export async function putPicture(store: Store, cutId: string, assetId: string, { changeId, isWanted = () => true }: { changeId?: string; isWanted?: () => boolean } = {}): Promise<void> {
  const url = pictureUrlOf(store, assetId);
  const tones = url && (await measure(url))?.tones;
  if (!isWanted()) return;
  const isDone = editVersion(
    store,
    cutId,
    (now) => {
      const picture = { id: assetId, ...(tones && { tones }) };
      return { ...now, picture, crop: cropFor(picture, now.design, now) };
    },
    "Change the picture",
    changeId,
  );
  if (!isDone) store.say("That version is gone, so its new picture went to the library.");
}
