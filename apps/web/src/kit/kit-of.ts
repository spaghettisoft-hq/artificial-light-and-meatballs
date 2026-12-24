import type { DataOf, EntityOf, Kind } from "../protocol";

type Brand = DataOf<"brand">;
type Campaign = DataOf<"campaign">;
type Card = NonNullable<Brand["outro"]>;
type Tone = NonNullable<Brand["tone"]>;

/** What the page's store and the worker's snapshot can both do. */
export type Shelf = {
  get<K extends Kind>(kind: K, id: string | undefined): EntityOf<K> | undefined;
  list<K extends Kind>(kind: K): readonly EntityOf<K>[];
};

/** Which layer said it. */
export type Layer = "workspace" | "campaign" | "project";

/** Everything a project takes from its workspace and its campaign. What nobody said is empty. */
export type Kit = {
  /** The workspace: the id of its first kit version. */
  workspaceId?: string;
  /** The kit version this project is made with. */
  brand?: EntityOf<"brand">;
  campaign?: EntityOf<"campaign">;
  name: string;
  brief: string;
  look: string;
  /** Close-ups that go along with every drawing. */
  lookAssetIds: readonly string[];
  humor: string;
  voice: string;
  serious: string;
  product: string;
  productAssetIds: readonly string[];
  claims: readonly string[];
  bannedWords: readonly string[];
  taglines: readonly string[];
  tone: Tone;
  castIds: readonly string[];
  placeIds: readonly string[];
  logoAssetIds: readonly string[];
  colors: Brand["colors"];
  fonts: readonly string[];
  sonicAssetIds: readonly string[];
  intro?: Card;
  outro?: Card;
  /** Where each value comes from. A field that nobody filled in isn't here. */
  from: { [F in KitField | "tone.rating" | "tone.swearing" | "tone.never"]?: Layer };
};
export type KitField = Exclude<keyof Kit, "workspaceId" | "brand" | "campaign" | "from" | "tone">;

const isSaid = (value: unknown): boolean =>
  typeof value === "string" ? value.trim() !== "" : Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null;

/** The version new work gets. */
const newest = (shelf: Shelf, workspaceId: string | undefined): EntityOf<"brand"> | undefined =>
  workspaceId === undefined ? undefined : shelf.list("brand")
    .filter(({ id, data }) => (data.productId ?? id) === workspaceId)
    .toSorted((a, b) => b.data.version - a.data.version || (a.id < b.id ? 1 : -1))[0];

/**
 * What a project is made with. The nearest layer wins, field by field, and an empty field takes the one above.
 * Only a campaign's look goes after the workspace's instead of replacing it. Nobody reads a `brand` directly
 * for a project, neither the page nor the worker.
 */
export function kitOf(shelf: Shelf, project: DataOf<"project"> | undefined): Kit {
  const pinned = project?.brandId ? shelf.get("brand", project.brandId) : undefined;
  const workspaceId = project?.productId ?? pinned?.data.productId ?? pinned?.id;
  const brand = pinned ?? newest(shelf, workspaceId);
  const own = project?.campaignId ? shelf.get("campaign", project.campaignId) : undefined;
  // One that was left behind when the project moved counts as none.
  const campaign = own?.data.productId === workspaceId ? own : undefined;
  return layered({ workspaceId, brand, campaign, film: project });
}

/** The same for a campaign's own page, or for a workspace's without one. */
export const kitOfCampaign = (shelf: Shelf, workspaceId: string, campaign?: EntityOf<"campaign">): Kit =>
  layered({ workspaceId, brand: newest(shelf, workspaceId), campaign, film: undefined });

type Layers = { workspaceId: string | undefined; brand: EntityOf<"brand"> | undefined; campaign: EntityOf<"campaign"> | undefined; film: DataOf<"project"> | undefined };

function layered({ workspaceId, brand, campaign, film }: Layers): Kit {
  const from: Kit["from"] = {};
  const above: Partial<Brand> = brand?.data ?? {};
  const near: Partial<Campaign> = campaign?.data ?? {};
  /** The first layer that says something. */
  const take = <T>(field: keyof Kit["from"], ...said: [Layer, T | undefined][]): T | undefined => {
    const found = said.find(([, value]) => isSaid(value));
    if (found) from[field] = found[0];
    return found?.[1];
  };
  const both = <F extends keyof Campaign & keyof Brand & KitField>(field: F) =>
    take<Brand[F] | Campaign[F]>(field, ["campaign", near[field]], ["workspace", above[field]]);
  const ownLook = [above.look, near.look].map((words) => words?.trim()).filter(Boolean).join("\n");
  const layerOfLook: Layer = isSaid(near.look) ? "campaign" : "workspace";
  const rating = take("tone.rating", ["campaign", near.tone?.rating], ["workspace", above.tone?.rating]);
  const swearing = take("tone.swearing", ["campaign", near.tone?.swearing], ["workspace", above.tone?.swearing]);
  const never = take("tone.never", ["campaign", near.tone?.never], ["workspace", above.tone?.never]);
  const intro = take("intro", ["workspace", above.intro]);
  const outro = take("outro", ["campaign", near.outro], ["workspace", above.outro ?? above.endCards?.[0]]);
  return {
    ...(workspaceId !== undefined && { workspaceId }),
    ...(brand && { brand }),
    ...(campaign && { campaign }),
    name: take("name", ["workspace", above.name]) ?? "",
    brief: take("brief", ["campaign", near.brief]) ?? "",
    // A film's own look is for one whose kit doesn't say.
    look: take("look", [layerOfLook, ownLook], ["project", film?.look?.trim()]) ?? "",
    lookAssetIds: both("lookAssetIds") ?? [],
    humor: both("humor") ?? "",
    voice: both("voice") ?? "",
    serious: both("serious") ?? "",
    product: take("product", ["workspace", above.product]) ?? "",
    productAssetIds: take("productAssetIds", ["workspace", above.productAssetIds]) ?? [],
    claims: take("claims", ["workspace", above.claims]) ?? [],
    bannedWords: take("bannedWords", ["workspace", above.bannedWords]) ?? [],
    taglines: both("taglines") ?? [],
    tone: { ...(rating && { rating }), ...(swearing && { swearing }), ...(never && { never }) },
    castIds: both("castIds") ?? [],
    placeIds: both("placeIds") ?? [],
    logoAssetIds: take("logoAssetIds", ["workspace", above.logoAssetIds]) ?? [],
    colors: take("colors", ["workspace", above.colors]) ?? [],
    fonts: take("fonts", ["workspace", above.fonts]) ?? [],
    sonicAssetIds: take("sonicAssetIds", ["workspace", above.sonicAssetIds]) ?? [],
    ...(intro && { intro }),
    ...(outro && { outro }),
    from,
  };
}

/** One look of a character: the pictures, colors, clothes and ways to get them right. `id` is absent for the first. */
export type LookOfThem = Pick<DataOf<"character">, "sheet" | "colors" | "outfits" | "usualOutfitId" | "recipes"> & { id?: string };

/** The look a project uses: the one made for its workspace, or else the first. */
export const lookFor = (character: DataOf<"character">, workspaceId: string | undefined): LookOfThem =>
  (workspaceId === undefined ? undefined : character.looks?.find(({ productId }) => productId === workspaceId)) ?? character;
