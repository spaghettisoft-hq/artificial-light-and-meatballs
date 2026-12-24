import type { EntityOf } from "../protocol";
import { useStore } from "../store";
import { Button, IconButton } from "../ui";
import { X } from "../ui/icons";
import { countText, moreLike, type Rights, setRights } from "./rights";
import { RightsChoice } from "./RightsChoice";
import { useKept } from "../shell/kept";
import type { Selection } from "../shell/selection";

type SelectionBarProps = { selection: Selection; shown: readonly EntityOf<"asset">[] };

/** Many files, one decision. It offers the rest of the batch, because an import is rarely one of a kind. */
export function SelectionBar({ selection, shown }: SelectionBarProps) {
  const store = useStore();
  const [note, setNote] = useKept("library.note");
  const { ids } = selection;
  if (ids.size === 0) return null;
  const picked = shown.filter(({ id }) => ids.has(id));
  const [first] = picked;
  const shared = first && picked.every(({ data }) => data.rights === first.data.rights) ? first.data.rights : undefined;
  const like = moreLike(ids, shown);
  const choose = (rights: Rights) => {
    setRights(store, [...ids], rights, note);
    setNote("");
    // Decided. If it was a slip, undo brings the words back and nothing is left selected by surprise.
    selection.clear();
  };
  return (
    <div className="selection-bar" role="region" aria-label="Selected files">
      <p>
        <b>{countText(ids.size)}</b>
        {like.length > 0 && (
          <Button look="quiet" onClick={() => selection.add(like)}>
            and {like.length} more like {ids.size === 1 ? "it" : "them"}
          </Button>
        )}
      </p>
      <input
        type="text"
        aria-label="A note for all of them"
        placeholder="Why, if it helps"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={(event) => event.key === "Escape" && event.currentTarget.blur()}
      />
      <RightsChoice value={shared} onChoose={choose} />
      <IconButton label="Clear the selection" keys="escape" icon={<X />} onClick={selection.clear} />
    </div>
  );
}
