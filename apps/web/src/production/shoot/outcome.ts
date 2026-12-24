import type { Reader } from "../../store/reader";
import type { Shot } from "../../story/read";
import { type Job, shotsInOrder, takeInFilm } from "../read";
import { hasFootage, standingOf } from "../standing";
import { follows, inWords, lastFollowed } from "./plan";

const isLive = ({ data }: Job): boolean => data.status === "queued" || data.status === "running";

/** How far the studio is with what he approved. Nothing once it is over. */
export function goingOn(store: Reader, projectId: string): string | undefined {
  // One more take of a shot can be over while the rest of the film is still being shot.
  const job = store.list("job", projectId).findLast((one) => follows(one) && isLive(one));
  return job && (job.data.progress?.message ?? "The first takes are on their way");
}

/** The cut that ALM put together, until there is a newer one or he has said yes to it. */
export function readyCut(store: Reader, projectId: string): string | undefined {
  const made = store.list("job", projectId).findLast(({ data }) => data.type === "produce" && typeof data.result?.cutId === "string")?.data.result?.cutId;
  const cut = store.get("cut", String(made));
  const isNewest = store.list("cut", projectId).every(({ data }) => !cut || data.number <= cut.data.number);
  return cut?.data.status === "draft" && isNewest ? cut.id : undefined;
}

export type Odd = { shot: Shot; why: string };

/** The shots the studio is still busy with: it may try one again, and somebody looks at each. */
function inTheWorks(store: Reader, projectId: string): Set<string> {
  const jobs = store.list("job", projectId);
  const quotes = new Set(jobs.filter((job) => follows(job) && isLive(job)).map(({ data }) => data.input.quoteId));
  return new Set(jobs.flatMap(({ data }) => (data.type === "generate" && quotes.has(data.input.quoteId) ? [String(data.input.shotId)] : [])));
}

/** The shots that didn't come out right, once the studio has done what it can. What he picked himself is right. */
export function oddOnes(store: Reader, projectId: string): Odd[] {
  if (!lastFollowed(store, projectId)) return [];
  const busy = inTheWorks(store, projectId);
  return shotsInOrder(store, projectId).filter(({ id }) => !busy.has(id)).flatMap((shot): Odd[] => {
    const standing = standingOf(store, shot);
    if (standing.type === "failed" && !hasFootage(store, shot)) return [{ shot, why: standing.why }];
    const take = takeInFilm(store, shot);
    return take?.data.critic?.isWrong && take.data.status !== "picked" ? [{ shot, why: take.data.critic.why }] : [];
  });
}

export function oddSentence(count: number): string {
  const many = inWords(count);
  return `${many.charAt(0).toUpperCase()}${many.slice(1)} ${count === 1 ? "shot" : "shots"} didn’t come out right`;
}
