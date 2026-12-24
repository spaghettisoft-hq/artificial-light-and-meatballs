import { useStore } from "../store";
import { isLocked } from "../story/read";
import { joinWithNext, remove } from "../story/scene-actions";
import { duplicateScenes, setStatus } from "../story/scenes";
import { Button, IconButton } from "../ui";
import { Combine, Copy, Trash2, X } from "../ui/icons";
import { type Selection, useSelected } from "./selection";

/** What can happen to the chosen scenes, in reach of a thumb. It is only here while something is chosen. */
export function SelectionBar({ selection }: { selection: Selection }) {
  const store = useStore();
  const chosen = useSelected(selection);
  if (chosen.size === 0) return null;
  const ids = [...chosen];
  const [first] = ids;
  const canJoin = ids.length === 1 && first && !isLocked(store.get("scene", first));
  const then = (act: () => void) => () => {
    act();
    selection.clear();
  };
  return (
    <div className="scene-choices" role="toolbar" aria-label="Chosen scenes">
      <span role="status">{ids.length === 1 ? "1 scene" : `${ids.length} scenes`}</span>
      <Button look="quiet" keys="o" onClick={then(() => setStatus(store, ids, "open"))}>
        Open
      </Button>
      <Button look="quiet" keys="r" onClick={then(() => setStatus(store, ids, "revise"))}>
        Revise
      </Button>
      <Button look="primary" keys="a" onClick={then(() => setStatus(store, ids, "approved"))}>
        Approve
      </Button>
      {canJoin && (
        <IconButton label="Join with the next" keys="shift+m" icon={<Combine />} onClick={then(() => joinWithNext(store, first))} />
      )}
      <IconButton label="Duplicate" keys="mod+d" icon={<Copy />} onClick={then(() => duplicateScenes(store, ids))} />
      <IconButton label="Delete" keys="backspace" icon={<Trash2 />} onClick={then(() => remove(store, ids))} />
      <IconButton label="Choose none" keys="escape" icon={<X />} onClick={selection.clear} />
    </div>
  );
}
