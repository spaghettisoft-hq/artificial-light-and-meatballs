import type { Reader } from "../../store/reader";
import { isLocked, scenesOf, type Shot } from "../../story/read";
import { ideaMark } from "../../writers/idea-mark";
import type { Takes } from "../booking";
import { coveredBeats, emptyScenes, type Job, shotsInOrder, speaksIn } from "../read";
import { hasFootage, standingOf } from "../standing";

/** Whether the studio follows a yes of his. A plan has none. */
export const follows = ({ data }: Job): boolean => data.type === "produce" && typeof data.input.approvalId === "string";

/** The last job that sees a yes through, from its takes to the cut. */
export const lastFollowed = (store: Reader, projectId: string): Job | undefined =>
  store.list("job", projectId).filter(follows).reduce<Job | undefined>((last, job) => (last && last.id > job.id ? last : job), undefined);

/**
 * The shots of a film that is ready to be shot in one go: every scene is Ready and has its shots, and nothing was
 * shot yet. Nothing for any other film. There he chooses shots himself.
 */
export function wholeFilm(store: Reader, projectId: string): Shot[] {
  const film = store.get("project", projectId)?.data;
  const scenes = scenesOf(store, projectId);
  if (film?.type !== "commercial" || scenes.length === 0 || !scenes.every(isLocked) || emptyScenes(store, projectId).length > 0 || lastFollowed(store, projectId)) return [];
  const shots = shotsInOrder(store, projectId);
  return shots.every((shot) => !hasFootage(store, shot) && standingOf(store, shot).type === "idle") ? shots : [];
}

/** A plan is for one script. When a line changes it is made again. */
export const planMark = (store: Reader, shots: readonly Shot[]): string =>
  ideaMark(shots.map((shot) => [shot.id, shot.data.camera, ...coveredBeats(store, shot).map(({ data }) => `${data.speaker ?? ""}: ${data.line}`)].join(" ")).join(" / "));

export const planFor = (store: Reader, projectId: string, mark: string): Job | undefined =>
  store.list("job", projectId).findLast(({ data }) => data.type === "produce" && data.input.mark === mark);

/** How many takes each shot gets. Without a plan the last one that somebody speaks in gets two, because the joke is rarely before that. */
export function takesIn(store: Reader, shots: readonly Shot[], plan: Job | undefined): Takes {
  const wanted = plan?.data.status === "succeeded" ? plan.data.result?.takes : undefined;
  if (Array.isArray(wanted)) {
    const isHere = new Set(shots.map(({ id }) => id));
    return new Map(wanted.flatMap(({ shotId, takes }: { shotId: string; takes: number }) => (isHere.has(shotId) && takes > 1 ? [[shotId, Math.min(takes, 2)] as const] : [])));
  }
  const last = shots.length > 2 ? shots.findLast((shot) => speaksIn(store, shot)) : undefined;
  return new Map(last ? [[last.id, 2]] : []);
}

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const inWords = (n: number): string => NUMBERS[n] ?? String(n);

/** "18 shots, two takes for the four that matter most". Which ones those are is a guess, so it claims no more. */
export function planSentence(shots: number, twice: number): string {
  const what = shots === 1 ? "One shot" : `${shots} shots`;
  if (twice === 0) return shots === 1 ? `${what}, one take` : `${what}, one take each`;
  return `${what}, two takes ${twice === 1 ? "for the one that matters most" : `for the ${inWords(twice)} that matter most`}`;
}
