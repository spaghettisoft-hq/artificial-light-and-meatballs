import { type RefObject, useState } from "react";
import { stillOf } from "../media";
import { type Store, useStore } from "../store";
import { Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { castToPick, type Person } from "./people";

/** What somebody looks like, in one picture: this one, or their front, or else the first there is. */
export function faceOf(store: Store, { data }: Person, first?: string): string | null {
  const front = data.sheet?.find(({ place }) => place === "front")?.assetId;
  for (const id of [first, front, ...data.referenceAssetIds, ...(data.mockups?.map(({ assetId }) => assetId) ?? [])]) {
    const asset = store.get("asset", id)?.data;
    const still = asset?.media === "image" && stillOf(asset);
    if (still) return still;
  }
  return null;
}

type CastPickerProps = { person: Person; projectId: string; anchor: RefObject<HTMLButtonElement | null>; open: boolean; onClose: () => void; onPick: (other: Person) => void };

/** Everybody he has. The one he picks plays this part. */
export function CastPicker({ person, projectId, anchor, open, onClose, onPick }: CastPickerProps) {
  const store = useStore();
  const [typed, setTyped] = useState("");
  const all = open ? castToPick(store, projectId, person) : [];
  const found = all.filter(({ data }) => data.name.toLowerCase().includes(typed.trim().toLowerCase()));
  const take = (one: Person | undefined) => {
    if (!one) return;
    onClose();
    setTyped("");
    onPick(one);
  };
  return (
    <Popover open={open} onClose={onClose} anchor={anchor} side="top" label={`Who plays ${person.data.name}`} className="cast-picker">
      {all.length === 0 ? <p>Nobody is in your cast yet.</p> : (
        <>
          <input type="search" aria-label="Find somebody" placeholder={`Who plays ${person.data.name}?`} value={typed} onChange={(event) => setTyped(event.currentTarget.value)} onKeyDown={(event) => event.key === "Enter" && take(found[0])} />
          <ul>
            {found.map((one) => {
              const face = faceOf(store, one);
              return (
                <li key={one.id}>
                  <BareButton type="button" onClick={() => take(one)}>
                    {face ? <img src={face} alt="" draggable={false} /> : <b aria-hidden="true">{one.data.name.slice(0, 1)}</b>}
                    {one.data.name}
                  </BareButton>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Popover>
  );
}
