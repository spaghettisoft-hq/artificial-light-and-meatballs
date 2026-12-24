import { campaignOf, campaignsOf, putIn } from "../campaigns/campaigns";
import { same, useSelect, useStore } from "../store";
import { MenuButton, type MenuItem } from "../ui";
import { Ellipsis } from "../ui/icons";
import { bringBack, putAway, remove } from "../projects/actions";
import { ProductMark } from "./Mark";
import { canLeave, moveTo, productAt, productOf, productsOf } from "./products";

type FilmMenuProps = { projectId: string; onSelect?: () => void };

/** What he can do with a film from outside it. */
export function FilmMenu({ projectId, onSelect }: FilmMenuProps) {
  const store = useStore();
  const project = useSelect((each) => each.get("project", projectId));
  const hereId = useSelect((each) => productOf(each, each.get("project", projectId))?.id);
  const products = useSelect(productsOf, same);
  // What is in a film can come after it, and an approval at any time.
  const mayLeave = useSelect((each) => project !== undefined && canLeave(each, project));
  const campaigns = useSelect((each) => campaignsOf(each, hereId));
  const inside = useSelect((each) => campaignOf(each, project, hereId));
  if (!project) return null;
  const { title, archived } = project.data;
  const others = products.filter(({ id }) => id !== hereId);
  const items: MenuItem[] = [
    ...campaigns.filter(({ id }) => id !== inside?.id).map((campaign) => ({ id: campaign.id, label: `Put in ${campaign.data.name}`, onSelect: () => putIn(store, [projectId], campaign) })),
    ...(inside ? [{ id: "no-campaign", label: `Take out of ${inside.data.name}`, onSelect: () => putIn(store, [projectId], null) }] : []),
    ...others.map((product, index) => ({ ...(index === 0 && campaigns.length > 0 && { divide: true }), id: product.id, label: `Move to ${product.name}`, icon: <ProductMark product={product} />, onSelect: () => void moveTo(store, [projectId], product) })),
    ...(hereId && mayLeave ? [{ id: "out", label: `Take out of ${productAt(store, hereId)?.name}`, onSelect: () => void moveTo(store, [projectId], null) }] : []),
    ...(onSelect && !archived ? [{ id: "select", label: "Select", keys: "x", divide: true, onSelect }] : []),
    archived ? { id: "back", label: "Bring back", onSelect: () => bringBack(store, projectId) } : { id: "away", label: "Put away", onSelect: () => putAway(store, projectId) },
    { id: "delete", label: "Delete", danger: true, onSelect: () => remove(store, projectId) },
  ];
  return <MenuButton label={`More for ${title}`} icon={<Ellipsis />} align="end" items={items} />;
}
