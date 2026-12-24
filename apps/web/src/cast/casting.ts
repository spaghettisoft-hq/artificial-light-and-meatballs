import { plainName } from "../film";
import type { DataOf, EntityOf } from "../protocol";
import { go, pageHref } from "../shell/router";
import type { Store } from "../store";
import { isOpenPart } from "./parts";

type Beat = EntityOf<"beat">;

let fresh: string | undefined;
/** Whether this character was added a moment ago, so his next words are about them. It answers once. */
export function isFresh(id: string): boolean {
  const was = fresh === id;
  fresh = undefined;
  return was;
}

/**
 * Adds somebody to the cast and opens their page. A name from a script takes its lines along, so a new
 * name later doesn't lose them. Lines in an approved scene are locked and go by the name.
 */
export function addToCast(store: Store, name = ""): void {
  let id = "";
  const isLocked = ({ data }: Beat) => store.get("scene", data.sceneId)?.data.status === "approved";
  // Another film may have somebody of its own by this name. Their lines stay theirs.
  const all = name ? store.list("beat").filter((beat) => plainName(beat.data.speaker ?? "") === plainName(name) && isOpenPart(store, beat)) : [];
  const lines = all.filter((beat) => !isLocked(beat));
  store.change(name ? `Cast ${name}` : "Add a character", (tx) => {
    const data: DataOf<"character"> = { name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...(!name && { stage: "mockup" }) };
    id = tx.create("character", { projectId: null, data });
    for (const line of lines) tx.patch("beat", line.id, { characterId: id });
  });
  fresh = id;
  go(pageHref("cast", id));
}
