import { showDrawing } from "../production/shots";
import { drawingPair } from "../production/stills";
import { pictureOf } from "../projects/film-facts";
import { same, useSelect, useStore } from "../store";
import { isLocked, type Scene } from "../story/read";
import { BareButton } from "../ui/Button";

/** The drawing that was here before, small, in the corner of the new one. A press swaps them, and another swaps them back. */
export function Before({ scene }: { scene: Scene }) {
  const store = useStore();
  const pair = useSelect((each) => drawingPair(each, scene), same);
  const picture = useSelect((each) => pictureOf(each, pair?.other.data.assetId));
  if (!pair || !picture || isLocked(scene)) return null;
  return (
    <BareButton type="button" className="card-before" tabIndex={-1} aria-label={pair.isNewer ? "Use the newer drawing" : "Use the drawing before this one"} data-tip={pair.isNewer ? "The newer one" : "The one before"} onClick={() => showDrawing(store, pair.shot, pair.other)}>
      <img src={picture} alt="" draggable={false} />
    </BareButton>
  );
}
