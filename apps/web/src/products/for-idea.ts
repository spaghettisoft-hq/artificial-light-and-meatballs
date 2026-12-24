import { type Campaign, campaignOf, campaignsOf } from "../campaigns/campaigns";
import { here } from "../shell/router";
import type { Store } from "../store";
import { lastWorked } from "./last-worked";
import { NEW, type Product, productAt, productOf, productsOf } from "./products";

const KEY = "alm.idea.product";

/** Remembers what he said an idea is for, because the next one often is too. Null is "no product". */
export function rememberProduct(id: string | null): void {
  try {
    localStorage.setItem(KEY, id ?? "none");
  } catch {
    // The next idea starts from his last film.
  }
}

function remembered(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Only words, one space apart. So a hyphen, a line break or a capital makes no other name of it, and no name is found inside a word. */
const wordsOf = (text: string): string => ` ${text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? ""} `;

/** Shorter words are in too many ideas to say anything. */
const TELLING = 5;

/** The campaign an idea is about. Its name is often half a sentence, so its longest word is enough: "a grandma one" is for "Talk to your Grandma". */
function campaignIn(store: Store, product: Product | undefined, text: string): Campaign | undefined {
  const said = wordsOf(text);
  const isIn = ({ data: { name } }: Campaign) => {
    const words = wordsOf(name).trim();
    const [longest = ""] = words.split(" ").toSorted((a, b) => b.length - a.length);
    return words !== "" && (said.includes(` ${words} `) || (longest.length >= TELLING && !wordsOf(product?.name ?? "").includes(` ${longest} `) && said.includes(` ${longest} `)));
  };
  return campaignsOf(store, product?.id).filter(isIn).toSorted((a, b) => b.data.name.length - a.data.name.length)[0];
}

/** The product an idea names. The longest name wins, so "Stage One" is not lost to "Stage". */
function named(products: readonly Product[], text: string): Product | undefined {
  const said = wordsOf(text);
  const isIn = ({ name }: Product) => wordsOf(name).trim() !== "" && said.includes(wordsOf(name));
  return products.filter(isIn).toSorted((a, b) => b.name.length - a.name.length)[0];
}

/** His own choice for an idea. Null is no product. */
export type Choice = { id: string; /** Null is no campaign. Without it ALM goes by his words. */ campaignId?: string | null | undefined } | null;
/** What an idea is for. */
export type Goal = { product: Product | undefined; campaign?: Campaign | undefined };

const goalOf = (product: Product | undefined): Goal => ({ product });

/** False on a new device, which has not heard from the studio yet. */
export const canTell = (store: Store): boolean => store.cursor !== null;

/** One he put away gets nothing new. */
const isOpen = (campaign: Campaign | undefined): boolean => campaign !== undefined && !campaign.data.archived;

/** What he is in. Undefined when that says nothing, as on Home. */
function inside(store: Store): Goal | undefined {
  const place = here();
  if (place.kind === "page" && (place.page !== "products" || !place.item || place.item === NEW)) return undefined;
  if (place.kind === "page") {
    const campaign = store.get("campaign", place.item ?? undefined);
    const product = productAt(store, campaign?.data.productId ?? place.item);
    return product && { product, ...(isOpen(campaign) && { campaign }) };
  }
  const project = store.get("project", place.id);
  const its = productOf(store, project);
  const campaign = campaignOf(store, project, its?.id);
  return project && { product: its, ...(isOpen(campaign) && { campaign }) };
}

/**
 * What is this idea for? The only place that says so. In this order: his own choice, what he is in, what it was
 * for when he took it back (`was`), the product it names, the last one he chose, and that of his last film.
 */
export function goalForIdea(store: Store, text: string, choice?: Choice, was?: string | null): Goal {
  const goal = productFor(store, text, choice, was);
  if (choice?.campaignId === null) return goal;
  // His own choice, then what he is in, then his words.
  const campaign = campaignsOf(store, goal.product?.id).find(({ id }) => id === choice?.campaignId) ?? goal.campaign ?? campaignIn(store, goal.product, text);
  return campaign ? { ...goal, campaign } : goal;
}

function productFor(store: Store, text: string, choice?: Choice, was?: string | null): Goal {
  if (choice === null) return goalOf(undefined);
  if (choice) return goalOf(productAt(store, choice.id));
  const place = inside(store);
  if (place) return place;
  if (was === null) return goalOf(undefined);
  const before = productAt(store, was);
  if (before) return goalOf(before);
  const said = named(productsOf(store), text);
  if (said) return goalOf(said);
  const last = remembered();
  if (last === "none") return goalOf(undefined);
  const chosen = productAt(store, last);
  if (chosen) return goalOf(chosen);
  const films = store.list("project").filter((project) => !project.data.archived && productOf(store, project) !== undefined);
  const newest = films.reduce<(typeof films)[number] | undefined>((best, film) => (!best || lastWorked(store, film) > lastWorked(store, best) ? film : best), undefined);
  return goalOf(productOf(store, newest));
}
