import { join } from "node:path";
import { ffmpeg } from "../../../../engines/tool.ts";
import { type Kit, kitOfCampaign } from "../../../web/src/kit/kit-of.ts";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { page, part } from "../agents/prompts.ts";
import { type JobContext, JobError } from "../job.ts";
import { Reading } from "../reading.ts";
import { isShareable } from "../snapshot.ts";

/** A workspace or one of its campaigns, and what he has made for it. */
export type Material = { kit: Kit; brand: EntityOf<"brand">; campaign: EntityOf<"campaign"> | undefined; shelf: Reading; films: readonly Reading[] };

/** Enough to hear how it talks. */
const MOST_FILMS = 6;
const LONGEST_FILM = 3500;

export async function materialOf({ library, signal }: JobContext, workspaceId: string, campaignId: string | undefined): Promise<Material> {
  const shelf = new Reading(await library.studio(signal));
  const campaign = shelf.get("campaign", campaignId);
  if (campaignId && campaign?.data.productId !== workspaceId) throw new JobError("That campaign isn't in ALM any more.");
  const kit = kitOfCampaign(shelf, workspaceId, campaign);
  if (!kit.brand) throw new JobError("That workspace isn't in ALM any more.");
  const versions = new Set(shelf.list("brand").filter(({ id, data }) => (data.productId ?? id) === workspaceId).map(({ id }) => id));
  const isIts = ({ data }: EntityOf<"project">) => (data.productId ? data.productId === workspaceId : data.brandId !== undefined && versions.has(data.brandId));
  // The newest say most about where it is going. An id starts with the time it was made.
  const newest = shelf.list("project").filter(isIts).toSorted((a, b) => (a.id < b.id ? 1 : -1)).slice(0, MOST_FILMS);
  const films = await Promise.all(newest.map(async ({ id }) => new Reading((await library.project(id, signal)).filter((one) => one.projectId === id || one.id === id))));
  return { kit, brand: kit.brand, campaign, shelf, films };
}

const quoted = (all: readonly string[]): string => all.map((one) => `“${one}”`).join(", ");

/** The book as it is, the brief they brought and their work, for somebody who fills in what is missing. */
export function describeMaterial({ kit, campaign, films }: Material, brief = ""): string {
  const { tone } = kit;
  const book = [
    `Name: ${kit.name}`,
    kit.product && `What it is: ${kit.product}`,
    kit.look && `Look: ${kit.look}`,
    kit.voice && `Voice: ${kit.voice}`,
    kit.humor && `What is funny here: ${kit.humor}`,
    kit.serious && `When it is serious: ${kit.serious}`,
    kit.taglines.length > 0 && `Taglines: ${quoted(kit.taglines)}`,
    kit.claims.length > 0 && `May say: ${quoted(kit.claims)}`,
    kit.bannedWords.length > 0 && `Never says: ${quoted(kit.bannedWords)}`,
    tone.rating && `Rating: ${tone.rating}`,
    tone.swearing && `Swearing: ${tone.swearing}`,
    tone.never && `Never shown or said: ${tone.never.join(", ")}`,
  ];
  return page(
    part("What the book says already", book.filter((line) => typeof line === "string" && line !== "") as string[]),
    campaign ? part("The campaign you fill in", [`Its name: ${campaign.data.name}`, `Their sentence: ${campaign.data.brief?.trim() || campaign.data.name}`]) : "",
    part("Brand brief", brief),
    part("What they have made for it so far, the newest first", films.map(describeFilm).filter(Boolean).join("\n\n")),
  );
}

function describeFilm(film: Reading): string {
  const [project] = film.list("project");
  if (!project) return "";
  const scenes = film.list("scene").map(({ id, data }) => {
    const beats = film.list("beat").filter((beat) => beat.data.sceneId === id);
    return [data.title, data.action, ...beats.map(({ data: { speaker, line, action } }) => [speaker && `${speaker}:`, line, action && `(${action})`].filter(Boolean).join(" "))].filter(Boolean).join("\n");
  });
  const { title, idea } = project.data;
  return [`## ${title}`, scenes.length > 0 ? scenes.join("\n\n") : idea].filter(Boolean).join("\n").slice(0, LONGEST_FILM);
}

const MOST_PICTURES = 4;

/** Its logo, its product and its look, for whoever says what they see. */
export async function picturesOf({ files, folder, signal }: JobContext, { kit, brand, shelf }: Material): Promise<string[]> {
  const ids = [...new Set([brand.data.iconAssetId, ...kit.logoAssetIds.slice(0, 1), ...kit.lookAssetIds.slice(0, 2), ...kit.productAssetIds.slice(0, 1)])];
  const found = ids.flatMap((id) => {
    const asset = shelf.get("asset", id);
    if (!asset || asset.data.media !== "image" || asset.data.photoOfPerson || !isShareable(asset.data)) return [];
    const { derived, sha256, mime } = asset.data;
    return [derived.poster ? { sha: derived.poster, mime: "image/jpeg" } : { sha: sha256, mime }];
  });
  return Promise.all(
    found.slice(0, MOST_PICTURES).map(async ({ sha, mime }, index) => {
      const picture = join(folder, `kit-${index}.jpg`);
      await ffmpeg(["-i", await files.download(sha, mime, signal), "-vf", "scale='min(1024,iw)':-2", "-frames:v", "1", picture], { signal });
      return picture;
    }),
  );
}

/** Whoever of the studio is in its films, the one who is in most of them first. Nobody real is offered: only the director casts them. */
export function castOf({ shelf, films }: Material): string[] {
  const count = new Map<string, number>();
  for (const film of films) {
    const here = new Set([...film.list("beat").map(({ data }) => data.characterId), ...film.list("shot").flatMap(({ data }) => data.characterIds)]);
    for (const id of here) if (id) count.set(id, (count.get(id) ?? 0) + 1);
  }
  const isCast = (id: string) => {
    const one = shelf.get("character", id);
    return one?.data.likeness === "fictional" && (one.data.stage ?? "approved") === "approved";
  };
  return [...count].filter(([id]) => isCast(id)).toSorted(([, a], [, b]) => b - a).map(([id]) => id).slice(0, 8);
}
