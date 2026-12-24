import { useMemo, useRef, useState } from "react";
import * as z from "zod/mini";
import type { EntityOf } from "../protocol";
import { same, useProjects, useSelect, useStore } from "../store";
import { campaignsOf } from "../campaigns/campaigns";
import { type Product, productOf, productsOf } from "./products";
import { type Filter, type Kind, NO_FILTER, NONE, type Shelf, shelvesOf } from "./shelves";

/** With this many he sees every title at a glance, and a field to search them is only in the way. */
const FEW = 12;
const KEY = "alm.projects.filter";
const saved = z.object({ product: z.nullable(z.string()), campaign: z._default(z.nullable(z.string()), null), kind: z.nullable(z.enum(["commercial", "presentation", "image", "meme"])), sort: z.enum(["worked", "newest", "name"]) });

function savedFilter(): Filter {
  try {
    return { ...NO_FILTER, ...saved.safeParse(JSON.parse(localStorage.getItem(KEY) ?? "null")).data };
  } catch {
    return NO_FILTER;
  }
}

/** What he typed last, for as long as the app is open. A search from last week would only hide films. */
let lastQuery = "";

export type Shelves = {
  shelves: Shelf[];
  total: number;
  filter: Filter;
  change: (update: Partial<Filter>) => void;
  /** There are enough to search. The sentence is there as soon as there are two. */
  isMany: boolean;
  /** Something is left out, and he needs the sentence to bring it back. */
  isFiltered: boolean;
  counts: { kinds: ReadonlyMap<Kind, number>; products: ReadonlyMap<string, number> };
};

/** The films on their shelves. `only` is the one product a page is about, and `within` the one campaign. */
export function useShelves(only?: string, within?: string): Shelves {
  const store = useStore();
  const [filter, setFilter] = useState((): Filter => (only ? { ...NO_FILTER, product: only, campaign: within ?? null } : { ...savedFilter(), query: lastQuery }));
  const everything = useProjects();
  const products = useSelect(productsOf, same);
  const all = useMemo(() => (only ? everything.filter((project) => productOf(store, project)?.id === only) : everything), [store, everything, products, only]);
  // A product he filtered by can be gone, or on another device.
  const isKnown = !filter.product || filter.product === NONE || products.some(({ id }) => id === filter.product);
  // The same goes for a campaign, and each belongs to one product.
  const hasCampaign = useSelect((each) => isKnown && campaignsOf(each, filter.product ?? undefined).some(({ id }) => id === filter.campaign));
  const asked = useMemo(() => ({ ...filter, product: isKnown ? filter.product : null, campaign: hasCampaign ? filter.campaign : null }), [filter, isKnown, hasCampaign]);
  const shelves = useSteadyShelves(store, all, asked, products);
  const counts = useMemo(() => {
    const kinds = new Map<Kind, number>();
    const inProduct = new Map<string, number>();
    for (const project of all) {
      const id = productOf(store, project)?.id ?? NONE;
      if ((!asked.product || asked.product === id) && (!asked.campaign || asked.campaign === project.data.campaignId)) kinds.set(project.data.type, (kinds.get(project.data.type) ?? 0) + 1);
      if (!asked.kind || asked.kind === project.data.type) inProduct.set(id, (inProduct.get(id) ?? 0) + 1);
    }
    return { kinds, products: inProduct };
  }, [store, all, asked.product, asked.campaign, asked.kind, products]);

  const change = (update: Partial<Filter>) => {
    const next = { ...asked, ...(update.product !== undefined && update.product !== asked.product && { campaign: null }), ...update };
    setFilter(next);
    if (only) return;
    lastQuery = next.query;
    try {
      localStorage.setItem(KEY, JSON.stringify({ product: next.product, campaign: next.campaign, kind: next.kind, sort: next.sort }));
    } catch {
      // It holds until the page closes.
    }
  };
  return { shelves, total: all.length, filter: asked, change, isMany: all.length > FEW || asked.query !== "", isFiltered: asked.query !== "" || asked.kind !== null || (!within && asked.campaign !== null) || (!only && asked.product !== null), counts };
}

/**
 * The order holds still while he looks, though the crew may be at work in ten films. What is new comes
 * first. A visit or another filter sorts them again.
 */
function useSteadyShelves(store: ReturnType<typeof useStore>, all: readonly EntityOf<"project">[], filter: Filter, products: readonly Product[]): Shelf[] {
  const places = useRef({ filter: "", shelves: new Map<string, number>(), films: new Map<string, number>() });
  return useMemo(() => {
    const shelves = shelvesOf(store, all, filter);
    const key = JSON.stringify(filter);
    const before = places.current;
    if (before.filter === key) {
      const place = (known: ReadonlyMap<string, number>, id: string) => known.get(id) ?? -1;
      for (const { films } of shelves) films.sort((a, b) => place(before.films, a.id) - place(before.films, b.id));
      shelves.sort((a, b) => Number(!a.product) - Number(!b.product) || place(before.shelves, a.id) - place(before.shelves, b.id));
    }
    places.current = {
      filter: key,
      shelves: new Map(shelves.map(({ id }, index) => [id, index])),
      films: new Map(shelves.flatMap(({ films }) => films).map(({ id }, index) => [id, index])),
    };
    return shelves;
    // A product's new name or logo is on its shelf too.
  }, [store, all, products, filter.query, filter.product, filter.campaign, filter.kind, filter.sort]);
}
