import * as z from "zod/mini";
import { kitOf, kitOfCampaign, type LookOfThem } from "../../../web/src/kit/kit-of.ts";
import { knownIn } from "../../../web/src/kit/known.ts";
import type { DataOf, EntityOf, PatchOf } from "../../../web/src/protocol/index.ts";
import { MOST_LOOK_PICTURES } from "../../../web/src/production/place-picture.ts";
import { settingsIn } from "../../../web/src/protocol/settings.ts";
import { type JobContext, JobError } from "../job.ts";
import { Reading } from "../reading.ts";

export type Person = EntityOf<"character">;
export type Place = NonNullable<DataOf<"character">["sheet"]>[number];

/** Somebody of this film, or of the studio, whom every film can have. */
export const personOf = async ({ library, projectId, signal }: JobContext, id: string): Promise<Person | undefined> =>
  (await library.find("character", id, projectId, signal)) ?? (await library.find("character", id, null, signal));

/** What is made for them belongs where they do, and not to the film that asked. */
export const atHome = (ctx: JobContext, person: Person): JobContext => ({ ...ctx, projectId: person.projectId });

/** The film and the studio as they are now. */
export async function shelfOf({ library, projectId, signal }: JobContext): Promise<Reading> {
  return new Reading(await (projectId ? library.project(projectId, signal) : library.studio(signal)));
}

/** One of their looks. The first one is on the person, and has no id. */
export function lookOf({ data }: Person, lookId: string | undefined): LookOfThem {
  if (lookId === undefined) return data;
  const found = data.looks?.find(({ id }) => id === lookId);
  if (!found) throw new JobError("That look isn't there any more.");
  return found;
}

/** What to patch for a look: fields of the person themselves, or the list of the others with this one changed. */
export const lookPatch = ({ looks = [] }: DataOf<"character">, lookId: string | undefined, fields: PatchOf<"character"> & Partial<Omit<LookOfThem, "id">>): PatchOf<"character"> =>
  lookId === undefined ? fields : { looks: looks.map((one) => (one.id === lookId ? { ...one, ...fields } as typeof one : one)) };

/** Whether a place shows what they usually wear. An outfit that is gone counts as that too. */
export const isUsual = ({ outfits, usualOutfitId }: Pick<LookOfThem, "outfits" | "usualOutfitId">, { outfitId }: Place): boolean =>
  outfitId === undefined || outfitId === usualOutfitId || !outfits?.some(({ id }) => id === outfitId);

/** The picture that says what they look like. Everything else is made to match it. */
export const frontOf = (look: LookOfThem): string | undefined => (look.sheet ?? []).find((place) => place.place === "front" && isUsual(look, place))?.assetId;

export type Style = {
  /** What everything looks like here. */
  words: string;
  /** Pictures that show how things are made here. */
  assetIds: readonly string[];
  /** It is somebody ALM knows, and nothing the director put on the kit. */
  isPerson: boolean;
};

/** Other films of the workspace, newest first, for the people in them. */
const MOST_FILMS = 4;

/** How things are made in a workspace, for this person, who isn't drawn there yet, or for nobody in particular: by the kit's own pictures, or else by somebody ALM knows from there. */
export async function styleOf(ctx: JobContext, workspaceId: string | undefined, personId?: string, campaignId?: string): Promise<Style> {
  const shelf = await shelfOf(ctx);
  const kit = ctx.projectId ? kitOf(shelf, shelf.get("project", ctx.projectId)?.data) : workspaceId ? kitOfCampaign(shelf, workspaceId, shelf.get("campaign", campaignId)) : undefined;
  if (!kit) return { words: "", assetIds: [], isPerson: false };
  const own = kit.lookAssetIds.filter((id) => {
    const asset = shelf.get("asset", id)?.data;
    return asset?.media === "image" && !asset.photoOfPerson && asset.rights !== "blocked";
  }).slice(0, MOST_LOOK_PICTURES);
  if (own.length > 0) return { words: kit.look, assetIds: own, isPerson: false };
  // A film without a workspace has nobody else's people, and somebody who belongs to one film stays in it.
  const others = kit.workspaceId === undefined ? [] : shelf.list("project").filter(({ id, data }) => id !== ctx.projectId && kitOf(shelf, data).workspaceId === kit.workspaceId).toSorted((a, b) => (a.id < b.id ? 1 : -1)).slice(0, MOST_FILMS);
  const shelves = [shelf, ...(await Promise.all(others.map(async ({ id }) => new Reading((await ctx.library.project(id, ctx.signal)).filter((one) => one.projectId === null || one.kind === "beat" || one.kind === "shot")))))];
  const known = shelves.flatMap((one) => knownIn(one, kit, ctx.projectId, personId) ?? []);
  const somebody = known.find(({ isInvented }) => isInvented) ?? known[0];
  return { words: kit.look, assetIds: somebody ? [somebody.assetId] : [], isPerson: somebody !== undefined };
}

/** How many he lets ALM draw at once. */
export const atOnce = (settings: Record<string, unknown> | undefined): number => settingsIn({ settings }).drawingsAtOnce;

export const assetIds = z.object({ assetIds: z.array(z.string()) });
