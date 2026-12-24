import { useCallback, useRef, useState } from "react";
import { putAwayAll } from "../projects/actions";
import type { Selection } from "../shell/selection";
import { same, useSelect, useStore } from "../store";
import { Button, IconButton, MenuList } from "../ui";
import { ChevronDown, X } from "../ui/icons";
import { ProductMark } from "./Mark";
import { canLeave, moveTo, productOf, productsOf } from "./products";

/** Several films, one decision. */
export function FilmsBar({ selection }: { selection: Selection }) {
  const store = useStore();
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const products = useSelect(productsOf, same);
  const ids = [...selection.ids];
  const films = useSelect((each) => ids.flatMap((id) => each.get("project", id) ?? []), same);
  const mayLeave = useSelect((each) => films.some((film) => canLeave(each, film)));
  if (films.length === 0) return null;
  const homes = new Set(films.map((film) => productOf(store, film)?.id));
  const move = (product: Parameters<typeof moveTo>[2]) => {
    void moveTo(store, ids, product);
    selection.clear();
  };
  return (
    <div className="films-bar" role="region" aria-label="Selected projects">
      <b>{films.length === 1 ? "1 project" : `${films.length} projects`}</b>
      {products.length > 0 && (
        <>
          <Button ref={button} aria-haspopup="menu" aria-expanded={isOpen} onClick={() => setOpen((was) => !was)}>
            Move to <ChevronDown />
          </Button>
          <MenuList
            open={isOpen}
            onClose={close}
            anchor={button}
            label="Move to a workspace"
            side="top"
            items={[
              ...products.map((product) => ({ id: product.id, label: product.name, icon: <ProductMark product={product} />, ...(homes.size === 1 && { checked: homes.has(product.id) }), onSelect: () => move(product) })),
              ...(mayLeave ? [{ id: "none", label: "No workspace", divide: true, onSelect: () => move(null) }] : []),
            ]}
          />
        </>
      )}
      <Button
        look="quiet"
        onClick={() => {
          putAwayAll(store, ids);
          selection.clear();
        }}
      >
        Put away
      </Button>
      <IconButton label="Clear the selection" keys="escape" icon={<X />} onClick={selection.clear} />
    </div>
  );
}
