import type { Shelf } from "../kit/kit-of";
import type { DataOf, EntityOf, ExportProblem } from "../protocol";

type Asset = EntityOf<"asset">;
type Person = EntityOf<"character">;

/** What comes from one place outside, so one answer is enough for all of it. */
export type Source = { id: string; title: string; files: readonly Asset[] };

/** Everything that waits for his word before something goes out, by what he thinks in. */
export type Open = {
  /** Friends' characters, from a workspace's own cast. */
  friends: readonly Person[];
  /** Pictures and sounds made for the brand, and what ALM made out of them. */
  ours: readonly Asset[];
  /** Music, type, stock and stand-ins. */
  sources: readonly Source[];
  /** Anybody else who is real, or a friend he left out. Each is a decision of its own. */
  parodies: readonly Person[];
  /** What no answer of his solves here, such as a file that is blocked. */
  stuck: readonly ExportProblem[];
};

/** `music` are the sounds that a cut plays as music, whatever the files say of themselves. */
export function sortOpen(problems: readonly ExportProblem[], shelf: Shelf, { out = new Set(), music = new Set() }: { out?: ReadonlySet<string>; music?: ReadonlySet<string> } = {}): Open {
  const friends: Person[] = [];
  const parodies: Person[] = [];
  const ours: Asset[] = [];
  const sources = new Map<string, Source & { files: Asset[] }>();
  const stuck: ExportProblem[] = [];
  const kept = keptByUs(shelf);
  const usual = new Set([...shelf.list("brand"), ...shelf.list("campaign")].flatMap(({ data }) => data.castIds ?? []));
  for (const problem of problems) {
    const id = problem.id ?? undefined;
    const person = problem.code === "parody_unsigned" ? shelf.get("character", id) : undefined;
    const file = problem.code === "rights_unknown" || problem.code === "rights_temp" ? shelf.get("asset", id) : undefined;
    if (person) (isFriend(person, usual) && !out.has(person.id) ? friends : parodies).push(person);
    else if (file) {
      const from = out.has(file.id) ? { id: "out", title: "What you left out" } : sourceOf(file, kept, music);
      if (!from) ours.push(file);
      else sources.set(from.id, { ...from, files: [...(sources.get(from.id)?.files ?? []), file] });
    } else stuck.push(problem);
  }
  return { friends, ours, sources: [...sources.values()], parodies, stuck };
}

/** What a workspace's kit still waits for: its own files, its cast and places and their pictures. An export asks the same. */
export function openInKit(shelf: Shelf, kit: DataOf<"brand">): ExportProblem[] {
  const people = (kit.castIds ?? []).flatMap((id) => shelf.get("character", id) ?? []);
  const places = (kit.placeIds ?? []).flatMap((id) => shelf.get("set", id) ?? []);
  const files = [
    ...kit.logoAssetIds, ...kit.sonicAssetIds, ...[...kit.endCards, kit.intro, kit.outro].map(fileOn), ...(kit.lookAssetIds ?? []), ...(kit.productAssetIds ?? []),
    ...people.flatMap(({ data }) => picturesOf(data)), ...places.flatMap(({ data }) => data.referenceAssetIds),
  ];
  return [
    ...people.filter(({ data }) => data.likeness === "parodyPending").map(({ id }) => ({ code: "parody_unsigned", message: "", kind: "character", id })),
    ...[...new Set(files)].flatMap((id) => {
      const rights = shelf.get("asset", id)?.data.rights;
      return id && (rights === "unknown" || rights === "temp") ? [{ code: `rights_${rights}`, message: "", kind: "asset", id }] : [];
    }),
  ];
}

/** Somebody of the studio's own whom he has said yes to, or who never needed it. One that ALM only proposed is nobody yet. */
export const isOnTheShelf = ({ projectId, data }: Person): boolean => projectId === null && (data.stage ?? "approved") === "approved";

/** Whom he put in a workspace's own cast. Anybody else could be a politician, and ALM never says for them that they agreed. */
const isFriend = (person: Person, usual: ReadonlySet<string>): boolean => isOnTheShelf(person) && usual.has(person.id);

type Kept = { /** What stands for the brand, wherever it was found. */ marks: ReadonlySet<string>; /** Pictures of its people, places and look. */ pictures: ReadonlySet<string> };

function keptByUs(shelf: Shelf): Kept {
  const marks = new Set<string>();
  const pictures = new Set<string>();
  const add = (to: Set<string>, ...ids: (string | undefined)[]) => ids.forEach((id) => id !== undefined && to.add(id));
  for (const { data } of shelf.list("brand")) {
    add(marks, ...data.logoAssetIds, ...data.sonicAssetIds, ...[...data.endCards, data.intro, data.outro].map(fileOn));
    add(pictures, ...(data.lookAssetIds ?? []), ...(data.productAssetIds ?? []));
  }
  for (const { data } of shelf.list("campaign")) {
    add(marks, fileOn(data.outro));
    add(pictures, ...(data.lookAssetIds ?? []));
  }
  for (const { data } of shelf.list("character")) add(pictures, ...picturesOf(data));
  for (const { data } of shelf.list("set")) add(pictures, ...data.referenceAssetIds);
  return { marks, pictures };
}

const fileOn = (card: DataOf<"brand">["outro"]): string | undefined => (card && "assetId" in card ? card.assetId : undefined);

const picturesOf = ({ referenceAssetIds, sheet = [], looks = [] }: DataOf<"character">): string[] => [
  ...referenceAssetIds,
  ...[...sheet, ...looks.flatMap((look) => look.sheet ?? [])].flatMap(({ assetId, candidateIds }) => (assetId ? [assetId, ...candidateIds] : candidateIds)),
];

const FONT = /font|\.(ttf|otf|woff2?)$/i;
const MUSIC = /^(score|music|audition|song)$/i;
/** How the worker writes that the director hasn't said yes to a provider's terms. */
const UNCONFIRMED = /Nobody has confirmed/;

/** Where a file comes from, when that is not us. */
function sourceOf({ id, data }: Asset, { marks, pictures }: Kept, music: ReadonlySet<string>): Omit<Source, "files"> | undefined {
  if (FONT.test(data.mime) || FONT.test(data.name)) return { id: "type", title: "Type" };
  if (marks.has(id) && data.rights !== "temp") return undefined;
  if (data.rights === "temp") return { id: `temp/${data.media}`, title: data.media === "audio" ? "A temporary sound" : "A temporary picture" };
  if (UNCONFIRMED.test(data.rightsNote ?? "")) {
    const maker = /^Made with (.+?)(,|\.| Nobody)/.exec(data.rightsNote ?? "")?.[1] ?? "a paid model";
    return { id: `made/${maker}`, title: `Made with ${maker}, whose terms nobody has checked` };
  }
  const site = siteOf(data.sourceUrl);
  if (site) return { id: `site/${site}`, title: `From ${site}` };
  if (data.media === "audio" && (music.has(id) || data.tags.some((tag) => MUSIC.test(tag)))) return { id: "music", title: "Music" };
  if (pictures.has(id) || data.origin !== "upload") return undefined;
  return { id: "added", title: "Files you added" };
}

/** The website a file is from. Our own machines are none. */
function siteOf(url: string | undefined): string | undefined {
  if (!url || !URL.canParse(url)) return undefined;
  const { hostname, protocol } = new URL(url);
  const isHome = !protocol.startsWith("http") || hostname === "localhost" || /^[\d.]+$/.test(hostname) || /\.(?:local|lan|internal|ts\.net)$/.test(hostname);
  return isHome ? undefined : hostname.replace(/^www\./, "");
}
