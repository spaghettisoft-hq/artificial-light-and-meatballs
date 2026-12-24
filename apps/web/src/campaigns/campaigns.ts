import type { Product } from "../products/products";
import { type DataOf, type EntityOf, newId } from "../protocol";
import { startKitJob } from "../kit/use-kit-job";
import { go, pageHref } from "../shell/router";
import type { Store } from "../store";

export type Campaign = EntityOf<"campaign">;

/** The campaigns of a workspace that he hasn't put away, by name. */
export const campaignsOf = (store: Store, workspaceId: string | undefined): Campaign[] =>
  workspaceId === undefined ? [] : store.list("campaign").filter(({ data }) => data.productId === workspaceId && !data.archived).toSorted((a, b) => a.data.name.localeCompare(b.data.name));

/** The one a project is in. One that was left behind when the project moved counts as none, as in `kitOf`. */
export function campaignOf(store: Store, project: EntityOf<"project"> | undefined, workspaceId: string | undefined): Campaign | undefined {
  const own = store.get("campaign", project?.data.campaignId);
  return own && own.data.productId === workspaceId ? own : undefined;
}

const LONGEST_NAME = 48;

/** The name he gives it in his sentence: what is before a colon or a dash, or else its first words. */
export function readCampaign(sentence: string): { name: string; brief: string; rating?: NonNullable<NonNullable<DataOf<"campaign">["tone"]>["rating"]> } {
  const said = sentence.trim();
  const [, before = "", after = ""] = /^([^:\n]{1,48}?)\s*(?::|\s[–—-]\s)\s*([\s\S]+)$/.exec(said) ?? [];
  const first = said.split(/[.\n,;]/)[0]?.trim() ?? "";
  const short = first.length > LONGEST_NAME ? first.slice(0, first.lastIndexOf(" ", LONGEST_NAME)).trim() || first.slice(0, LONGEST_NAME) : first;
  const name = before.trim() || short;
  const brief = before ? after.trim() : said === name ? "" : said;
  // Written as on a poster, so “a PG one” counts and “the g in dog” does not.
  const rating = /(?<![\w-])(PG-13|PG|G|R)(?![\w-])/.exec(brief)?.[1] as "G" | "PG" | "PG-13" | "R" | undefined;
  return { name, brief, ...(rating && { rating }) };
}

/** One sentence is all it takes, and ALM fills in the rest from it. Returns its id, or null when he said nothing. */
export function makeCampaign(store: Store, workspaceId: string, sentence: string): string | null {
  const { name, brief, rating } = readCampaign(sentence);
  if (!name) return null;
  const id = newId();
  store.change(`Start ${name}`, (tx) => tx.create("campaign", { id, projectId: null, data: { name, productId: workspaceId, ...(brief && { brief }), ...(rating && { tone: { rating } }) } }));
  if (brief) void startKitJob(store, "kit", workspaceId, id);
  return id;
}

export const isUsed = (store: Store, campaignId: string): boolean => store.list("project").some(({ data }) => data.campaignId === campaignId);

/** With projects in it, it is only put away, because they are made with it. */
export function removeCampaign(store: Store, { id, data }: Campaign, workspace: Product): void {
  const isKept = isUsed(store, id);
  store.change(isKept ? `Put ${data.name} away` : `Delete ${data.name}`, (tx) => (isKept ? tx.patch("campaign", id, { archived: true }) : tx.delete(id)));
  store.say(isKept ? `${data.name} is put away. Its projects stay as they are.` : `${data.name} is deleted.`);
  go(pageHref("products", workspace.id), { replace: true });
}

/** Puts projects in a campaign of the workspace they are in, or in none. */
export function putIn(store: Store, projectIds: readonly string[], campaign: Campaign | null): void {
  const moving = projectIds.flatMap((id) => store.get("project", id) ?? []).filter(({ data }) => (data.campaignId ?? null) !== (campaign?.id ?? null));
  const [first] = moving;
  if (!first) return;
  const what = moving.length === 1 ? first.data.title : `${moving.length} projects`;
  store.change(campaign ? `Put ${what} in ${campaign.data.name}` : `Take ${what} out of its campaign`, (tx) => {
    for (const { id } of moving) tx.patch("project", id, { campaignId: campaign?.id ?? null });
  });
}
