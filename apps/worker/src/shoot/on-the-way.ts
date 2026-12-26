import { isDeepStrictEqual } from "node:util";
import * as z from "zod/mini";
import { type EntityOf, quoteResult, type Recipe } from "../../../web/src/protocol/index.ts";
import { Refused } from "../http.ts";
import type { JobContext } from "../job.ts";
import { log } from "../log.ts";
import type { Reading } from "../reading.ts";
import { idFrom } from "../writes.ts";

type Job = EntityOf<"job">;

/** One yes: what he approved, and the quote whose takes and voices it started. */
export type Yes = { approvalId: string; quoteId: string };

/** Everything that this yes started, and the second tries. An approval can also pay for what came before or after. */
export function paidWith(now: Reading, { approvalId, quoteId }: Yes): Job[] {
  const jobs = now.list("job").filter(({ data }) => data.type === "generate" && data.paid?.approvalId === approvalId);
  const first = jobs.filter(({ data }) => data.input.quoteId === quoteId);
  const second = new Set(first.map(({ id }) => again(id)));
  return [...first, ...jobs.filter(({ data }) => second.has(String(data.input.quoteId)))];
}

const isLive = ({ data }: Job): boolean => data.status === "queued" || data.status === "running";
/** The quote for the one more try of a job. Its id says so, so nobody tries twice, whatever crashes. */
const again = (jobId: string): string => idFrom(jobId, "again");

/**
 * What a yes still waits for, as a sentence, or nothing when all of it is over. A take that failed for
 * certain is tried once more on the way, if what he approved has room for it. One whose charge is unclear is
 * never touched, because it may have been paid for, and neither is one whose files aren't the ones he approved, or
 * one that a provider's filter turned down, because the same thing would be turned down again.
 */
export async function onTheWay(ctx: JobContext, now: Reading, yes: Yes): Promise<string | undefined> {
  const approval = now.get("approval", yes.approvalId);
  const jobs = paidWith(now, yes);
  const isComing = jobs.some(isLive) || (approval?.data.status === "approved" && (await tryAgain(ctx, now, approval, jobs)));
  if (!isComing) {
    // The library makes small copies of what has just landed, and the critic looks at those.
    const isPrepared = jobs.every(({ data }) => {
      const asset = now.get("asset", String(data.result?.assetId));
      return !asset || asset.data.derived.proxy !== undefined || !isNew(asset);
    });
    return isPrepared ? undefined : "Getting the takes ready to look at";
  }
  const takes = jobs.filter(({ data }) => data.input.shotId);
  return `${takes.filter((job) => !isLive(job)).length} of ${takes.length} takes are here`;
}

const PREPARED_WITHIN_MS = 600_000;
const isNew = ({ updatedAt }: EntityOf<"asset">): boolean => Date.now() - Date.parse(updatedAt) < PREPARED_WITHIN_MS;

/** Whether another try is on its way, or was started now. */
async function tryAgain(ctx: JobContext, now: Reading, { id, data }: EntityOf<"approval">, jobs: readonly Job[]): Promise<boolean> {
  const started = new Set(jobs.map(({ data: job }) => String(job.input.quoteId)));
  const tries = new Set(jobs.map((job) => again(job.id)));
  let left = data.capCenticredits - data.spentCenticredits - data.reservedCenticredits;
  let isComing = false;
  for (const job of jobs.filter((one) => didFail(one) && isStillWanted(now, one, jobs))) {
    const quoteId = again(job.id);
    if (started.has(quoteId) || tries.has(String(job.data.input.quoteId))) continue;
    const quote = now.get("job", quoteId);
    const result = quoteResult.safeParse(quote?.data.result).data;
    // His yes was to the files of the first try. When the new price is for others, that is for him to say.
    if (result && !isDeepStrictEqual(result.referenceHashes?.[0] ?? {}, job.data.input.referenceHashes ?? {})) continue;
    const price = result?.centicredits[0] ?? job.data.paid?.quoteCenticredits ?? 0;
    if (price > left || quote?.data.status === "failed" || quote?.data.status === "cancelled") continue;
    left -= price;
    if (quote && isLive(quote)) isComing = true;
    else isComing = (await (quote ? send(ctx, `/api/approvals/${id}/jobs`, { quoteId }) : ask(ctx, quoteId, job))) || isComing;
  }
  return isComing;
}

/** It failed, what it cost is known, and it was sent or could be. One whose files changed since the yes, or that a filter turned down, needs another yes. */
const didFail = ({ data }: Job): boolean => data.status === "failed" && !data.paid?.referenceChanged && !data.paid?.moderation && (data.paid?.state === "failed" || data.paid?.state === "refunded");

/** The shot is still in the film, and none of its jobs is unclear. */
function isStillWanted(now: Reading, { data }: Job, jobs: readonly Job[]): boolean {
  const { shotId, beatId } = data.input;
  if (!now.get("shot", String(shotId)) && !now.get("beat", String(beatId))) return false;
  return !jobs.some((one) => one.data.paid?.state === "unknown" && one.data.input.shotId === shotId && one.data.input.beatId === beatId);
}

async function ask(ctx: JobContext, id: string, { projectId, data }: Job): Promise<boolean> {
  const { shotId, beatId, recipe } = data.input;
  const { costCenticredits: _, ...wanted } = recipe as Recipe;
  return send(ctx, "/api/quotes", { id, projectId, items: [{ ...(shotId ? { shotId } : { beatId }), recipe: wanted }] });
}

/** False when ALM says no, such as when somebody was blocked meanwhile. Then the first try was the last. */
async function send({ http, signal }: JobContext, path: string, json: object): Promise<boolean> {
  try {
    await http.json(z.unknown(), path, { method: "POST", json, signal });
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    log("a take isn't tried again", { path, why: error.message });
    return false;
  }
}
