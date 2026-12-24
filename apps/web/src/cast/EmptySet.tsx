import { isGoing, startWork, useWork } from "../crew/jobs";
import { stillOf } from "../media";
import { isDrawable } from "../production/drawing";
import { canBeDrawnEmpty, emptySetWords, hasCloseUps, lookPictures, ownPicture } from "../production/place-picture";
import type { EntityOf } from "../protocol";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";

/** The place as ALM drew it, with nobody in it. Every drawing there follows it, and he can say yes, no or nothing. */
export function EmptySet({ set }: { set: EntityOf<"set"> }) {
  const store = useStore();
  const { id, projectId, data } = set;
  const works = useWork("place", projectId ?? "").filter(({ input }) => input.setId === id);
  const picture = useSelect((each) => each.get("asset", data.emptyAssetId));
  const mayDraw = useSelect((each) => isDrawable(each, projectId) && canBeDrawnEmpty(set));
  const own = useSelect((each) => ownPicture(each, set));
  // From other words, it no longer goes along.
  const isOld = useSelect((each) => data.emptyFrom !== undefined && (data.emptyFrom !== emptySetWords(each, set) || (data.emptyAssetId !== undefined && !hasCloseUps(each.get("asset", data.emptyAssetId), lookPictures(each, projectId)))));
  const last = works.at(-1);
  const isDrawing = isGoing(last);
  if (!projectId || (!mayDraw && !picture)) return null;
  const draw = () => startWork(store, "place", projectId, { setId: id, ...(data.emptyAssetId && { over: data.emptyAssetId }) });
  const use = () => store.change("Use the drawing of a place", (tx) => tx.patch("set", id, { referenceAssetIds: [...new Set([...(data.emptyAssetId ? [data.emptyAssetId] : []), ...data.referenceAssetIds])] }));
  const isUsed = picture !== undefined && own === picture.id;
  const said = isDrawing
    ? "Drawing it with nobody in it. About a minute."
    : last?.status === "failed"
      ? last.error
      : !picture
        ? own
          ? "Your picture goes along to every drawing here."
          : "Drawn once with nobody in it, it looks the same in every scene."
        : isUsed
          ? "This is what the place looks like."
          : own
            ? "Your own picture goes along, and not this one."
            : isOld
              ? "You have changed the words since. Until it is drawn again, the scenes go by the words."
              : "Every drawing here follows it.";
  return (
    <section className="empty-set" aria-labelledby="empty-set">
      <h2 id="empty-set">With nobody in it</h2>
      {picture && <img src={stillOf(picture.data) ?? ""} alt={`${data.name || "The place"} with nobody in it`} />}
      <p role={last?.status === "failed" && !isDrawing ? "alert" : undefined}>{said}</p>
      <div>
        {picture && !isUsed && !isOld && <Button onClick={use}>Use it</Button>}
        {mayDraw && (
          <Button look="quiet" disabled={isDrawing} onClick={draw}>
            {picture ? "Draw it again" : "Draw it empty"}
          </Button>
        )}
      </div>
    </section>
  );
}
