import { waitsForPick } from "../film";
import type { EntityOf } from "../protocol";
import type { Moderation } from "../protocol/kinds";
import { priceAt } from "../protocol";
import { PROVIDERS } from "../protocol/providers";
import type { Reader } from "../store/reader";
import type { Shot } from "../story/read";
import { isForDrawing } from "./drawing";
import { type Job, type Take, takesOf, watchable } from "./read";

/** What is going on with a shot, in the order it matters to him. */
export type Standing =
  /** The provider may have charged. Only he can say. */
  | { type: "unknown"; take: Take; job: Job }
  | { type: "running"; take: Take; job: Job | undefined; fraction: number | undefined; message: string; isQueued: boolean }
  /** The last try came to nothing. With `moderation` the provider's filter turned it down, and the same again would be too. */
  | { type: "failed"; take: Take; why: string; moderation?: Moderation; /** What it cost all the same, when that is known. */ charged?: number }
  | { type: "idle" };

export const standingOf = (store: Reader, shot: Shot): Standing => standingIn(store, takesOf(store, shot));

/**
 * The same for filming alone: a drawing for the storyboard that is on its way or didn't work out is no take, and
 * nothing waits for it. One that may have been charged still counts, because nothing is sent before that is settled.
 */
export function filmingOf(store: Reader, shot: Shot): Standing {
  const standing = standingOf(store, shot);
  return standing.type === "unknown" ? standing : standingIn(store, takesOf(store, shot).filter(({ data }) => !isForDrawing(data)));
}

function standingIn(store: Reader, takes: readonly Take[]): Standing {
  // Its file can be here already. Picking it or turning it down says nothing about what it cost.
  for (const take of takes) {
    const job = lostJob(store, take);
    if (job) return { type: "unknown", take, job };
  }
  const waiting = takes.filter(({ data }) => data.status === "waiting").map((take) => ({ take, job: store.get("job", take.data.jobId) }));
  const first = waiting.find(({ job }) => job?.data.status === "running") ?? waiting[0];
  if (first) {
    const { progress, status } = first.job?.data ?? {};
    const message = status === "running" ? (progress?.message ?? "Starting") : "Next in line";
    return { type: "running", ...first, fraction: progress?.fraction, message, isQueued: status !== "running" };
  }
  const last = takes.at(-1);
  if (last?.data.status === "failed") {
    const lastJob = store.get("job", last.data.jobId)?.data;
    const approvalId = lastJob?.paid?.approvalId;
    // A sibling take under the same approval that was cancelled after a moderation refusal surfaces the refusal that stopped it.
    const refused = !lastJob?.paid?.moderation && lastJob?.status === "cancelled" && approvalId
      ? takes.findLast((take) => {
          const paid = store.get("job", take.data.jobId)?.data.paid;
          return take.data.status === "failed" && paid?.approvalId === approvalId && paid.moderation !== undefined;
        })
      : undefined;
    const shown = refused ?? last;
    const { moderation, chargedCenticredits: charged } = store.get("job", shown.data.jobId)?.data.paid ?? {};
    return { type: "failed", take: shown, why: shown.data.reason ?? "This one didn't work out.", ...(moderation && { moderation }), ...(charged !== undefined && { charged }) };
  }
  return { type: "idle" };
}

/** The job behind a take, if nobody knows yet whether it was charged. */
export function lostJob(store: Reader, take: Take): Job | undefined {
  const job = store.get("job", take.data.jobId);
  return job?.data.paid?.state === "unknown" ? job : undefined;
}

/** Whether a shot has no footage and nothing going on. One that failed waits for him to change it first. */
export const needsTake = (store: Reader, shot: Shot): boolean => !hasFootage(store, shot) && standingOf(store, shot).type === "idle";

export const hasFootage = (store: Reader, shot: Shot): boolean =>
  watchable(takesOf(store, shot)).some((take) => !waitsForPick(take) && store.get("asset", take.data.assetId)?.data.media === "video");

/** Jobs whose charge passed its price. ALM sends their provider nothing until he says so. */
export const stoppers = (store: Reader): EntityOf<"job">[] => store.list("job").filter(({ data }) => data.paid?.stoppedProvider);

/** "Higgsfield charged 37.5 credits for a take it priced at 18.75." */
export function whyStopped({ data: { paid } }: Job): string {
  if (!paid) return "";
  return `${providerName(paid.provider)} charged ${priceAt(paid.provider, paid.chargedCenticredits ?? 0)} for a take it priced at ${priceAt(paid.provider, paid.quoteCenticredits)}. ALM sends it nothing more until you say so.`;
}

export const providerName = (provider: string): string => PROVIDERS.get(provider)?.label ?? provider.charAt(0).toUpperCase() + provider.slice(1);
