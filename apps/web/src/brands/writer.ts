import type { EntityOf, PatchOf } from "../protocol";
import { type Product, productAt } from "../products/products";
import { go, pageHref } from "../shell/router";
import { useStore } from "../store";
import type { KitProps } from "./Kit";
import { openForEdit } from "./versions";

export type Writer = KitProps & { into: () => string };

/** How the page changes the version it shows. An older one is for looking at. */
export function useWriter(product: Product, kit: EntityOf<"brand">): Writer {
  const store = useStore();
  const { id } = kit;
  const follow = (next: string) => {
    if (next !== id) go(pageHref("products", product.id), { replace: true });
    return next;
  };
  return {
    kit,
    readOnly: (product.versions[0]?.id ?? id) !== id,
    // Two changes can come before the next render, such as two logos dropped together. The second goes on from the first.
    write: (label: string, patch: PatchOf<"brand">) => follow(openForEdit(store, productAt(store, id)?.kit.id ?? id, patch, label)),
    into: () => follow(openForEdit(store, id)),
  };
}
