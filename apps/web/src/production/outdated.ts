import type { Entity } from "../protocol";
import { same, type Store } from "../store";
import type { Shot } from "../story/read";
import { isForDrawing, peopleShown, stillRecipe } from "./drawing";
import { type Bought, boughtWith } from "./locked";
import { type Approval, coveredBeats, materialsOf, takesOf } from "./read";
import { hasCutPictures, isRecipeOfNow } from "./recipe";
import { voiceRecipe } from "./voices";

/**
 * Whether something that a request would buy isn't what it was when it was priced. A yes to it would buy the words
 * from back then, so it takes a new price. What this page asked for was made from the shot, so it has to be the
 * same to the letter. An agent writes a recipe of its own, and there it counts whether anybody changed the shot since.
 */
export function isOutdated(store: Store, approval: Approval): boolean {
  const isFromHere = approval.updatedBy.type === "owner";
  return boughtWith(store, approval.id).some((work) => {
    const since = store.get("job", work.quoteId)?.updatedAt ?? approval.updatedAt;
    const isTouched = (...parts: readonly (Entity | undefined)[]) => parts.some((one) => one && Date.parse(one.updatedAt) > Date.parse(since));
    const shot = store.get("shot", work.shotId);
    if (shot) {
      const isStill = isForDrawing(work);
      // A drawing is made from the people in it, and a clip from the drawing. A new one of those touches nothing in the shot.
      const sources = () => (isStill ? peopleShown(store, shot, "paid") : [store.get("asset", materialsOf(store, shot).start), ...takesOf(store, shot).filter(({ data }) => data.assetId && isForDrawing(data))]);
      const isChanged = () => isTouched(shot, store.get("scene", shot.data.sceneId), ...coveredBeats(store, shot), ...sources());
      // The recipe names the pictures that were cut for a camera move, and not where they were cut.
      return isStillAsked(store, shot, work) ? !isStill && hasCutPictures(store, shot) && isChanged() : isFromHere || isChanged();
    }
    const beat = store.get("beat", work.beatId);
    // It isn't in the film any more.
    if (!beat) return true;
    return voiceRecipe(beat, "").prompt !== work.recipe.prompt && (isFromHere || isTouched(beat));
  });
}

function isStillAsked(store: Store, shot: Shot, { recipe }: Bought): boolean {
  if (isRecipeOfNow(store, shot, recipe)) return true;
  // The studio adds the price. Its words name the pictures in their order, so that counts too.
  return isForDrawing({ recipe }) && same({ ...recipe, costCenticredits: undefined }, stillRecipe(store, shot, "paid"));
}
