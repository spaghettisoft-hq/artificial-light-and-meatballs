import { nameIn } from "../memes/meme";
import { type DataOf, newId } from "../protocol";
import type { Store } from "../store";
import type { Cut } from "./edit/shots";
import { nextName } from "./family/names";
import { nextNumber } from "./first-cut";

/**
 * An approved cut is fixed, so what he changes on it goes in the next one. So does whatever he did before
 * this device knew, which the studio can't take any more.
 */
export function startNext(store: Store, cut: Cut & { projectId: string }, label: string, edit: Partial<DataOf<"cut">> = {}): { cutId: string; changeId: string | null } {
  const { projectId } = cut;
  const id = newId();
  const number = nextNumber(store, projectId);
  const { renderAssetId: _made, soundCheck: _heard, ...kept } = cut.data;
  const meme = nameIn(edit.signs ?? kept.signs);
  const data: DataOf<"cut"> = { ...kept, ...edit, number, name: meme ?? nextName(cut, number), parentId: cut.id, status: "draft" };
  const changeId = store.change(`${label} in ${meme === undefined ? data.name : "a new version"}`, (tx) => {
    tx.create("cut", { id, projectId, data });
    if (store.get("project", projectId)?.data.mainCutId === cut.id) tx.patch("project", projectId, { mainCutId: id });
  });
  // Only now, so there is no moment without his words.
  store.dropRefused(cut.id, data);
  store.say(meme === undefined ? `${cut.data.name} is approved, so this is ${data.name}.` : "That one is approved, so this is a new version.");
  return { cutId: id, changeId };
}
