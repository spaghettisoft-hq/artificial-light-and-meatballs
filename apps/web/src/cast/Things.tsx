import { useCallback, useRef, useState } from "react";
import { Picker } from "../library/Picker";
import { posterOf } from "../media";
import type { EntityOf } from "../protocol";
import { pageHref } from "../shell/router";
import { useSelect, useStore } from "../store";
import { IconButton } from "../ui";
import { Warehouse, X } from "../ui/icons";
import { BlankPart, Part } from "./Part";

/** Props that belong to them, from Sets. */
export function Things({ character }: { character: EntityOf<"character"> }) {
  const store = useStore();
  const { id, data } = character;
  const { propIds = [] } = data;
  const props = useSelect((each) => propIds.flatMap((prop) => each.get("set", prop) ?? []));
  const [isAdding, setAdding] = useState(false);
  const anchor = useRef<HTMLElement>(null);
  const add = (beside: HTMLElement) => {
    anchor.current = beside;
    setAdding(true);
  };
  const toggle = (prop: string) => {
    const has = propIds.includes(prop);
    store.change(has ? "Take away a prop" : "Give them a prop", (tx) => tx.patch("character", id, { propIds: has ? propIds.filter((each) => each !== prop) : [...propIds, prop] }));
  };
  return (
    <>
      {props.length === 0 ? (
        <BlankPart title="Carries" words="Props that belong to them" onAdd={add} />
      ) : (
        <Part title="Carries" add="Add a prop from Sets" onAdd={add}>
          <ul className="sheet-things">
            {props.map((prop) => (
              <Thing key={prop.id} prop={prop} onRemove={() => toggle(prop.id)} />
            ))}
          </ul>
        </Part>
      )}
      <Picker
        open={isAdding}
        onClose={useCallback(() => setAdding(false), [])}
        anchor={anchor}
        label="Choose a prop"
        kinds={["set"]}
        category="prop"
        chosen={propIds}
        projectId={character.projectId}
        onPick={({ ids: [picked] }) => picked && toggle(picked)}
      />
    </>
  );
}

function Thing({ prop: { id, data }, onRemove }: { prop: EntityOf<"set">; onRemove: () => void }) {
  const picture = useSelect((store) => data.referenceAssetIds.flatMap((ref) => store.get("asset", ref) ?? []).find((asset) => posterOf(asset.data)));
  return (
    <li>
      <a href={pageHref("sets", id)}>
        {picture ? <img src={posterOf(picture.data) ?? ""} alt="" loading="lazy" /> : <Warehouse />}
        <span>
          <b>{data.name || "Unnamed"}</b>
          {data.description}
        </span>
      </a>
      <IconButton label={`Take ${data.name || "it"} away`} icon={<X />} onClick={onRemove} />
    </li>
  );
}
