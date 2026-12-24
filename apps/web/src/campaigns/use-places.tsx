import { ProductMark } from "../products/Mark";
import { canLeave, moveTo, type Product, productsOf } from "../products/products";
import { same, useSelect, useStore } from "../store";
import type { MenuItem } from "../ui";
import { type Campaign, campaignsOf, putIn } from "./campaigns";

/** Everywhere a project can belong: each workspace, and under it its campaigns. */
export function usePlaces(projectId: string, product: Product | undefined, campaign: Campaign | undefined): MenuItem[] {
  const store = useStore();
  const project = useSelect((each) => each.get("project", projectId));
  const products = useSelect(productsOf, same);
  const campaigns = useSelect((each) => productsOf(each).flatMap(({ id }) => campaignsOf(each, id)));
  // An approval can come at any time, and then it can't leave.
  const mayLeave = useSelect((each) => project !== undefined && canLeave(each, project));
  if (!project) return [];
  const put = (to: Product, within: Campaign | null) => {
    if (to.id === product?.id) putIn(store, [projectId], within);
    else void moveTo(store, [projectId], to, within ?? undefined);
  };
  if (products.length === 0) return [];
  return [
    ...products.flatMap((each) => [
      { id: each.id, label: each.name, icon: <ProductMark product={each} />, checked: product?.id === each.id && !campaign, onSelect: () => put(each, null) },
      ...campaigns
        .filter(({ data }) => data.productId === each.id)
        .map((one) => ({ id: one.id, label: `${each.name}, ${one.data.name}`, icon: <ProductMark product={each} />, checked: campaign?.id === one.id, onSelect: () => put(each, one) })),
    ]),
    ...(mayLeave ? [{ id: "none", label: "No workspace yet", checked: !product, divide: true, onSelect: () => void moveTo(store, [projectId], null) }] : []),
  ];
}
