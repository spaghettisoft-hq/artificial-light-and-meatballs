import { wish, type Wish } from "../cards/note";
import { isGoing, startWork, type Work, workOf } from "../crew/jobs";
import type { DataOf, EntityOf, JobInputs } from "../protocol";
import { type Store, useSelect } from "../store";
import type { Reader } from "../store/reader";
import { isOfOldFront } from "./old-front";
import { type Place, type Target, VIEWS, viewsOf } from "./sheet";

type Character = EntityOf<"character">;

/** What is being made of somebody right now, wherever it was asked for. */
export type Making = {
  /** The rest of the sheet is on its way. */
  isWhole: boolean;
  /** The front of another look is, and the rest waits for his yes to it. */
  isFront: boolean;
  /** Single pictures he asked for again. */
  again: { place: string; feeling?: string; over?: string }[];
  /** How many versions of a new face are still to come. */
  versions: number;
  /** What it does at the moment, or what it waits for. */
  says: string;
  /** Why the last one stopped. */
  failed: string;
  /** One picture he asked for that didn't come, with what it takes to ask again. */
  stuck?: { jobId: string; input: Work["input"] };
};

const HOW_MANY = 3;

/** Every job about this person in this look, oldest first. */
function worksOf(store: Store, { id, projectId }: Character, lookId: string | undefined): Work[] {
  const isTheirs = ({ input }: Pick<Work, "input">) => input.characterId === id && input.lookId === lookId;
  const known = store.list("job").filter(({ data }) => (data.type === "develop" || data.type === "mockup") && isTheirs(data)).map(({ id: jobId, data }): Work => ({ id: jobId, ...data }));
  const waiting = (["develop", "mockup"] as const).flatMap((type) => workOf(store, type, projectId)).filter((one) => one.status === "waiting" && isTheirs(one));
  return [...known, ...waiting].sort((a, b) => (a.id < b.id ? -1 : 1));
}

const resultOf = ({ result }: Work): unknown[] => (Array.isArray(result?.assetIds) ? result.assetIds : []);

export function makingOf(store: Store, character: Character, lookId?: string): Making {
  const works = worksOf(store, character, lookId);
  const going = works.filter(isGoing);
  const last = works.at(-1);
  const mockups = going.filter(({ type }) => type === "mockup");
  // Ids go up with time, so these came since he asked. One of a job that is done belongs to no place that is left.
  const done = new Set(works.flatMap((one) => (isGoing(one) ? [] : resultOf(one))));
  const [first] = mockups;
  const here = first ? (character.data.mockups ?? []).filter(({ assetId }) => assetId > first.id && !done.has(assetId)).length : 0;
  const only = going.flatMap(({ input }) => (typeof input.only === "object" && input.only !== null ? [input.only as Making["again"][number]] : []));
  const count = ({ input }: Work) => (typeof input.over === "string" ? 1 : typeof input.count === "number" ? input.count : HOW_MANY);
  const isRest = going.some(({ type, input }) => type === "develop" && input.only === undefined);
  // From the front he approved everything is made at once. A look without one gets that first.
  const hasFront = lookId === undefined || frontOf(character.data) !== undefined;
  const isStuck = last?.status === "failed" && last.type === "develop" && (last.input.only !== undefined || !hasFront);
  return {
    isWhole: isRest && hasFront,
    isFront: isRest && !hasFront,
    again: only,
    versions: Math.max(0, mockups.reduce((sum, one) => sum + count(one), 0) - here),
    says: going.at(-1)?.progress?.message ?? (going.length > 0 ? "Next in line" : ""),
    failed: last?.status === "failed" ? (last.error ?? "That didn’t work.") : "",
    ...(isStuck && { stuck: { jobId: last.id, input: last.input } }),
  };
}

/** The same until something in it changes. */
export function useMaking(character: Character, lookId?: string): Making {
  return JSON.parse(useSelect((store) => JSON.stringify(makingOf(store, character, lookId)))) as Making;
}

/** What ALM draws for a whole sheet, beside the front. */
const WHOLE: readonly Target[] = [
  ...VIEWS.slice(1).map((place): Target => ({ place })),
  ...(["neutral", "happy", "sad", "angry", "surprised", "afraid"] as const).map((feeling): Target => ({ place: "face", feeling })),
  { place: "hands" }, { place: "pose" },
];

const has = (store: Reader, data: DataOf<"character">, { place, feeling }: Target): boolean =>
  (VIEWS.some((view) => view === place) ? viewsOf(data) : (data.sheet ?? [])).some((one) => one.place === place && one.feeling === feeling && (one.assetId !== undefined || one.candidateIds.some((id) => !isOfOldFront(store, data, id))));

/** Whether this place comes with the rest of a sheet. */
export const isPartOfWhole = ({ place, feeling, outfitId }: Target): boolean => outfitId === undefined && WHOLE.some((one) => one.place === place && one.feeling === feeling);

/** What a whole sheet has and this one doesn't. */
export const missingIn = (store: Reader, data: DataOf<"character">): Target[] => WHOLE.filter((one) => !has(store, data, one));

export const frontOf = (data: DataOf<"character">): string | undefined => viewsOf(data).find(({ place }) => place === "front")?.assetId;

/** Places with a picture that he hasn't said yes to. A photo is only there to compare with, and so is who they were. */
export const toApprove = (store: Store, data: DataOf<"character">): { place: Place; assetId: string }[] =>
  (data.sheet ?? []).flatMap((place) => {
    const next = place.assetId ? undefined : place.candidateIds.find((id) => store.get("asset", id) && !store.get("asset", id)?.data.photoOfPerson && (place.place === "front" || !isOfOldFront(store, data, id)));
    return next ? [{ place, assetId: next }] : [];
  });

/** Has ALM make whatever is missing, from the approved front. */
export const makeWhole = (store: Store, { id, projectId }: Character, lookId?: string): string => startWork(store, "develop", projectId, { characterId: id, ...(lookId && { lookId }) });

/** Asks once more for what didn't come. */
export function tryAgain(store: Store, { projectId }: Character, { settings: _, run: _r, ...input }: Work["input"]): void {
  startWork(store, "develop", projectId, input as JobInputs["develop"]);
}

/** Has one picture drawn again, the way he says. */
export function makeAgain(store: Store, { id, projectId }: Character, { place, feeling, outfitId }: Target, over: string, note: Wish, lookId?: string): void {
  startWork(store, "develop", projectId, { characterId: id, ...(lookId && { lookId }), only: { place, ...(feeling && { feeling }), ...(outfitId && { outfitId }), over, note: wish.parse(note) } });
}
