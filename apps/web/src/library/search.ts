import type { DataOf, EntityOf } from "../protocol";
import type { Rights } from "./rights";

type Asset = EntityOf<"asset">;
export type Media = DataOf<"asset">["media"];

export type Filter = {
  query: string;
  media: Media | null;
  /** A project's ID. */
  from: string | null;
  rights: Rights | null;
};

export const NO_FILTER: Filter = { query: "", media: null, from: null, rights: null };

/** What the filter needs to know about projects. */
export type Places = {
  titleOf: (projectId: string | null) => string;
  /** Files a project uses, wherever they live. */
  usedIn: (projectId: string) => ReadonlySet<string>;
};

const MEDIA_WORDS: Record<Media, string> = {
  video: "video clip footage",
  image: "still image picture photo",
  audio: "audio sound music",
  document: "document file",
};
const ORIGIN_WORDS: Record<DataOf<"asset">["origin"], string> = {
  upload: "added",
  generated: "generated",
  import: "imported",
  render: "render",
  scratch: "scratch",
};

const texts = new WeakMap<object, { name: string; rest: string }>();

function textOf({ data }: Asset): { name: string; rest: string } {
  const known = texts.get(data);
  if (known) return known;
  const rest = [data.tags.join(" "), MEDIA_WORDS[data.media], ORIGIN_WORDS[data.origin], data.rightsNote ?? "", data.sourceUrl ?? ""];
  const made = { name: data.name.toLowerCase(), rest: rest.join(" ").toLowerCase() };
  texts.set(data, made);
  return made;
}

/** A word in the name counts most, and most of all where a word starts. 0 when a word is missing. */
function rankOf(words: readonly string[], asset: Asset, title: string): number {
  if (words.length === 0) return 1;
  const { name, rest } = textOf(asset);
  let rank = 0;
  for (const word of words) {
    const at = name.indexOf(word);
    if (at === 0 || (at > 0 && !/[\p{L}\p{N}]/u.test(name[at - 1] ?? ""))) rank += 4;
    else if (at > 0) rank += 3;
    else if (title.includes(word)) rank += 2;
    else if (rest.includes(word)) rank += 1;
    else return 0;
  }
  return rank;
}

/**
 * The files that answer a filter, best first, then newest. `assets` is newest first. `keep` stays whatever the filter says, while the director edits it.
 */
export function findAssets(assets: readonly Asset[], filter: Filter, places: Places, keep?: string): Asset[] {
  const words = filter.query.toLowerCase().split(/\s+/).filter(Boolean);
  const { media, from, rights } = filter;
  const used = from ? places.usedIn(from) : null;
  const titles = new Map<string | null, string>();
  const found: { asset: Asset; rank: number }[] = [];
  for (const asset of assets) {
    const { data, projectId, id } = asset;
    if (id !== keep) {
      if (media && data.media !== media) continue;
      if (rights && data.rights !== rights) continue;
      if (from && projectId !== from && !used?.has(id)) continue;
    }
    let title = titles.get(projectId);
    if (title === undefined) titles.set(projectId, (title = places.titleOf(projectId).toLowerCase()));
    const rank = rankOf(words, asset, title);
    if (rank > 0) found.push({ asset, rank });
  }
  if (words.length > 0) found.sort((a, b) => b.rank - a.rank);
  return found.map(({ asset }) => asset);
}
