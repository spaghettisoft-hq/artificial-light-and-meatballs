import { steadyId } from "../artboard/steady-id";
import { isGoing, startWork, type Work, workOf } from "../crew/jobs";
import { nextNumber } from "../cut/first-cut";
import { startNext } from "../cut/next-version";
import type { EntityOf } from "../protocol";
import { same, type Store } from "../store";
import { type Layout, type Meme, nameOf, readMeme, slotsOf, writeMeme } from "./meme";
import type { Moment } from "./moments";
import { readWords, takeWords } from "./words-draft";

export type Cut = EntityOf<"cut">;
type Asset = EntityOf<"asset">;

const PER_ROUND = 3;

export const memeIn = (store: Store, cut: Cut): Meme | undefined => readMeme(cut.data, (id) => store.get("asset", id)?.data);

/** Everything written at once shares the start of its id, which is the time it was asked for. */
const roundKey = (id: string): string => id.slice(0, 13);

/** The options, newest round first. A version that somebody made of one sits in its round. */
export function roundsOf(store: Store, projectId: string): Cut[][] {
  const rounds = new Map<string, Cut[]>();
  const cuts = store.list("cut", projectId).filter((cut) => memeIn(store, cut));
  const root = (cut: Cut): Cut => {
    const parent = cuts.find(({ id }) => id === cut.data.parentId);
    return parent && parent !== cut ? root(parent) : cut;
  };
  for (const cut of cuts.sort((a, b) => a.data.number - b.data.number)) {
    const key = roundKey(root(cut).id);
    rounds.set(key, [...(rounds.get(key) ?? []), cut]);
  }
  return [...rounds].sort(([a], [b]) => (a < b ? 1 : -1)).map(([, round]) => round);
}

/** The last picture or clip he added, and when, which is what the next round is about. */
function lastAdded(store: Store, projectId: string): { referenceId: string; asset: Asset } | undefined {
  const added = store.list("reference", projectId).sort((a, b) => (a.id < b.id ? 1 : -1));
  return added.flatMap(({ id, data }) => {
    const asset = store.get("asset", data.assetId);
    return asset?.data.media === "image" || asset?.data.media === "video" ? [{ referenceId: id, asset }] : [];
  })[0];
}

export const sourceOf = (store: Store, projectId: string): Asset | undefined => lastAdded(store, projectId)?.asset;

/** What he typed becomes the project's idea, if it has none yet. */
export function giveIdea(store: Store, projectId: string): void {
  if (store.get("project", projectId)?.data.idea?.trim() || !readWords(projectId).trim()) return;
  store.change("Say what is funny", (tx) => tx.patch("project", projectId, { idea: readWords(projectId).trim() }));
  takeWords(projectId, (work) => store.whenSaved(work));
}

/** Why the writers may not look, in a sentence. Nothing when they may. */
export function whyPrivate(source: Asset | undefined): string | null {
  if (source?.data.silentOnly) return "This clip is private, so nobody outside sees it. The words are yours.";
  if (source?.data.rights === "blocked") return `${source.data.name} is blocked, so nobody outside sees it. The words are yours.`;
  return null;
}

/** Why ALM can't use his file, once it has tried. */
export function whyUnusable(store: Store, projectId: string, source: Asset | undefined): string | undefined {
  if (!source || source.data.width) return undefined;
  const tried = store.list("job", projectId).filter(({ data }) => data.type === "derive" && data.input.assetId === source.id);
  return tried.find(({ data }) => data.status === "failed")?.data.error;
}

export const isRound = ({ input }: Work): boolean => (input.context as { ask?: unknown } | undefined)?.ask === "memes";

/** How many options a round still owes. */
export const stillToCome = (store: Store, projectId: string, round: Work | undefined): number => {
  if (!round || !isGoing(round)) return 0;
  const made = store.list("cut", projectId).filter(({ id }) => roundKey(id) === roundKey(round.id)).length;
  return Math.max(0, PER_ROUND - made);
};

/** Whether this round has put anything on the table. */
export const hasOptions = (round: Work, cuts: readonly Cut[]): boolean => cuts.some(({ id }) => roundKey(id) === roundKey(round.id));

/** Asks for three. With the same id it asks once, however often this runs. */
export function askWriters(store: Store, projectId: string, { source, wish = "", id }: { source?: Asset | undefined; wish?: string; id?: string }): void {
  startWork(store, "crew", projectId, { prompt: wish, context: { ask: "memes", ...(source && { assetId: source.id }) } }, id);
}

/** Whether the writers were ever asked, for this very round or at all. */
export const wasAsked = (store: Store, projectId: string, id?: string): boolean => workOf(store, "crew", projectId).some((work) => (id ? work.id === id : isRound(work)));

/**
 * The first round for a picture, or for an idea without one, has an id of its own. So it happens once,
 * whoever opens the project. It sorts by when he added the picture here, which may be long after the
 * file was made.
 */
export const firstRoundId = (store: Store, projectId: string): string => steadyId(lastAdded(store, projectId)?.referenceId ?? projectId, `memes/${projectId}`);

const STARTERS: Record<"video" | "image" | "words", readonly Layout[]> = {
  video: ["bar", "over", "open"],
  image: ["bar", "over", "line"],
  words: ["poster", "note", "sign"],
};

/** Three to write on himself, when nobody else may look. */
export function makeStarters(store: Store, projectId: string, source: Asset | undefined, moment: Moment | undefined): void {
  const project = store.get("project", projectId);
  if (!project) return;
  const round = firstRoundId(store, projectId);
  const first = nextNumber(store, projectId);
  const { fps, idea = "" } = project.data;
  const kind = source?.data.media === "video" ? "video" : source ? "image" : "words";
  store.change(
    "Three to write on",
    (tx) => {
      for (const [index, layout] of STARTERS[kind].entries()) {
        const meme: Meme = {
          layout,
          // Only his own words go in, and only where they fit as they are.
          words: { [slotsOf(layout).at(-1) ?? "words"]: idea.length <= 90 ? idea : "", ...(layout === "sign" && { head: "Notice" }) },
          places: {},
          shape: "original",
          muted: false,
          ...(source && { picture: pictureOf(source, moment) }),
        };
        const data = { name: nameOf(meme), number: first + index, status: "draft" as const, basis: {}, ...writeMeme(meme, fps) };
        tx.create("cut", { id: steadyId(round, String(index)), projectId, data });
      }
    },
    steadyId(round, "starters"),
  );
}

function pictureOf({ id, data }: Asset, moment: Moment | undefined): NonNullable<Meme["picture"]> {
  const ratio = data.width && data.height ? data.width / data.height : 1;
  const isClip = data.media === "video";
  return { assetId: id, media: isClip ? "video" : "image", ratio, in: moment?.in ?? 0, frames: isClip ? (moment?.frames ?? 1) : 0, focus: { x: 50, y: 50 } };
}

/**
 * One step in what a meme says or shows, done to the meme as it is now. An approved one is fixed, so its
 * first change starts the next version. `before` is what it was, for a cut that is no meme any more.
 * Returns the cut that has it.
 */
export function saveMeme(store: Store, cutId: string, label: string, make: (meme: Meme) => Meme, before?: Meme): string {
  const cut = store.get("cut", cutId);
  const meme = cut && (memeIn(store, cut) ?? before);
  if (!cut || !meme) return cutId;
  const next = make(meme);
  const fields = { name: nameOf(next), ...writeMeme(next, cut.data.format.fps) };
  const { projectId } = cut;
  if (cut.data.status !== "approved" || !projectId) {
    store.change(label, (tx) => tx.patch("cut", cutId, fields));
    return cutId;
  }
  if (same({ ...cut.data, ...fields }, cut.data)) return cutId;
  return startNext(store, { ...cut, projectId }, label, fields).cutId;
}

/** The first of a line of versions, which tells them from the other options. */
export function rootOf(store: Store, cut: Cut): string {
  const parent = store.get("cut", cut.data.parentId);
  return parent ? rootOf(store, parent) : cut.id;
}

/** The one he is going with. It is also the project's face everywhere else. */
export function pickMeme(store: Store, projectId: string, cut: Cut): void {
  const project = store.get("project", projectId);
  const picture = memeIn(store, cut)?.picture?.assetId;
  if (!project || project.data.mainCutId === cut.id) return;
  store.change("Pick a meme", (tx) => tx.patch("project", projectId, { mainCutId: cut.id, ...(picture && { coverAssetId: picture }) }));
}
