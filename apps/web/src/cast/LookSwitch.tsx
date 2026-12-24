import { useCallback, useRef, useState } from "react";
import { productsOf } from "../products/products";
import { type EntityOf, newId } from "../protocol";
import { useSelect, useStore } from "../store";
import { MenuList, SegmentedControl } from "../ui";
import { makeWhole } from "./making";

type Character = EntityOf<"character">;
const FIRST = "first";

type LooksProps = { character: Character; lookId: string | undefined; onChange: (lookId: string | undefined) => void };

/** The same person made for different workspaces. Nothing shows while there is one look. */
export function Looks({ character: { data }, lookId, onChange }: LooksProps) {
  const { looks = [] } = data;
  if (looks.length === 0) return null;
  const options = [{ value: FIRST, label: "First look" }, ...looks.map(({ id, name }) => ({ value: id, label: name || "Another look" }))];
  return (
    <div className="sheet-looks">
      <SegmentedControl label="Look" value={lookId ?? FIRST} options={options} onChange={(next) => onChange(next === FIRST ? undefined : next)} />
    </div>
  );
}

/** Makes somebody for another workspace. It begins with their front, drawn from the one he approved. */
export function useAnotherLook(character: Character, onMade: (lookId: string) => void) {
  const store = useStore();
  const { id, data } = character;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const taken = new Set(data.looks?.map(({ productId }) => productId));
  const workspaces = useSelect(productsOf).filter((one) => !taken.has(one.id));
  const make = (productId: string, name: string) => {
    const lookId = newId();
    store.change(`Make ${data.name || "them"} for ${name}`, (tx) => tx.patch("character", id, { looks: [...(data.looks ?? []), { id: lookId, name, productId, sheet: [] }] }));
    onMade(lookId);
    makeWhole(store, character, lookId);
  };
  const menu = (
    <>
      <span ref={anchor} />
      <MenuList open={open} onClose={useCallback(() => setOpen(false), [])} anchor={anchor} label="Which workspace is it for" align="end" items={workspaces.map(({ id: productId, name }) => ({ id: productId, label: name || "Unnamed", onSelect: () => make(productId, name) }))} />
    </>
  );
  return { canMake: workspaces.length > 0, ask: () => setOpen(true), menu };
}
