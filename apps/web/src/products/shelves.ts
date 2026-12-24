import type { DataOf, EntityOf } from "../protocol";
import { score } from "../shell/match";
import type { Store } from "../store";
import { lastWorked } from "./last-worked";
import { type Product, productOf } from "./products";

type Project = EntityOf<"project">;
export type Kind = DataOf<"project">["type"];
export type Sort = "worked" | "newest" | "name";
/** `product` is a product's id, or "none" for what has no product. */
/** `campaign` is one of that product's. */
export type Filter = { query: string; product: string | null; campaign: string | null; kind: Kind | null; sort: Sort };
export const NO_FILTER: Filter = { query: "", product: null, campaign: null, kind: null, sort: "worked" };
export const NONE = "none";

export type Shelf = { id: string; product: Product | undefined; films: Project[] };

export function inOrder(store: Store, projects: readonly Project[], sort: Sort): Project[] {
  if (sort === "name") return projects.toSorted((a, b) => a.data.title.localeCompare(b.data.title, undefined, { numeric: true, sensitivity: "base" }));
  const worked = new Map(sort === "worked" ? projects.map((project) => [project, lastWorked(store, project)]) : []);
  // An id starts with the time it was made.
  return projects.toSorted((a, b) => (worked.get(b) ?? "").localeCompare(worked.get(a) ?? "") || (a.id < b.id ? 1 : -1));
}

/** The films a filter leaves, on one shelf for each product. The shelf with the first film is the first shelf. */
export function shelvesOf(store: Store, projects: readonly Project[], { query, product, campaign, kind, sort }: Filter): Shelf[] {
  const asked = query.trim();
  const shown = projects.filter((project) => {
    if (kind && project.data.type !== kind) return false;
    if (asked && score(asked, project.data.title) === 0) return false;
    if (campaign && project.data.campaignId !== campaign) return false;
    return !product || (productOf(store, project)?.id ?? NONE) === product;
  });
  const shelves = new Map<string, Shelf>();
  for (const project of inOrder(store, shown, sort)) {
    const its = productOf(store, project);
    const id = its?.id ?? NONE;
    const shelf = shelves.get(id);
    if (shelf) shelf.films.push(project);
    else shelves.set(id, { id, product: its, films: [project] });
  }
  const all = [...shelves.values()];
  if (sort === "name") all.sort((a, b) => (a.product?.name ?? "").localeCompare(b.product?.name ?? ""));
  // Work without a product waits at the end.
  return all.sort((a, b) => Number(!a.product) - Number(!b.product));
}
