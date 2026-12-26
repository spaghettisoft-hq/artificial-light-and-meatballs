import * as z from "zod/mini";
import { toCenticredits } from "../provider.ts";

export const transactions = z.object({
  cursor: z.nullish(z.string()),
  items: z.array(z.object({ action: z.string(), created_at: z.string(), credits: z.number(), display_name: z.string() })),
});
export type Transaction = z.infer<typeof transactions>["items"][number];
/** A job on the account, whoever started it. */
export type AccountJob = { id: string; created_at: string; display_name: string; status: string };

/** In 100 real jobs the charge came 15 ms to 1 s after the job. */
export const SPEND_WITHIN_MS = 5_000;
/** The two real refunds came within two minutes. An owed one is not forgotten for a day. */
export const REFUND_WITHIN_MS = 86_400_000;

const at = ({ created_at }: { created_at: string }): number => Date.parse(created_at);
const amount = ({ credits }: Transaction): number => toCenticredits(Math.abs(credits));

/**
 * What a job was charged. Higgsfield's transactions don't name the job, so this pairs up every job of the
 * model with every charge near it. Only when there is one way to do that, with nothing left over, is a charge
 * certain. Otherwise it returns nothing, even if the likely answer looks good.
 */
export function spentOn(job: AccountJob, jobs: readonly AccountJob[], all: readonly Transaction[]): number | undefined {
  const ours = pairFor(job, ofModel(job, jobs), ofModel(job, all).filter(({ action }) => action === "spend"), SPEND_WITHIN_MS);
  return typeof ours === "object" ? amount(ours) : undefined;
}

/** What came back for a failed job: an amount, `none` so far, or `unclear` when it may be another job's. */
export function refundOf(job: AccountJob, jobs: readonly AccountJob[], all: readonly Transaction[]): number | "none" | "unclear" {
  const failed = ofModel(job, jobs).filter(({ status }) => isFailed(status));
  const refunds = ofModel(job, all).filter(({ action }) => action === "refund");
  const ours = pairFor(job, failed, refunds, REFUND_WITHIN_MS);
  return typeof ours === "object" ? amount(ours) : ours;
}

/** Whether every one of these has a transaction of its own and they are all of one size. Then it doesn't matter whose is whose. */
function areAllAlike(jobs: readonly AccountJob[], all: readonly Transaction[], fits: (one: AccountJob, two: Transaction) => boolean): boolean {
  const byTime = (a: { created_at: string }, b: { created_at: string }): number => at(a) - at(b);
  const [ones, twos] = [jobs.toSorted(byTime), all.toSorted(byTime)];
  return ones.every((one, index) => {
    const two = twos[index];
    return two !== undefined && fits(one, two) && amount(two) === amount(twos[0] ?? two);
  });
}

/** The transactions have names of their own for some models, and one name can stand for several. */
const LEDGER_NAMES: Readonly<Record<string, string>> = { "Text to Speech V2": "Voiceover", "Mirelo Text to Audio": "Sound Effects" };
const ledgerName = ({ display_name: name }: { display_name: string }): string => LEDGER_NAMES[name] ?? name;
const ofModel = <T extends { display_name: string }>(job: AccountJob, all: readonly T[]): T[] => all.filter((one) => ledgerName(one) === ledgerName(job));

/** The transaction that has to be this job's, by pairing off whatever has only one partner until nothing is left. */
function pairFor(job: AccountJob, jobs: readonly AccountJob[], all: readonly Transaction[], withinMs: number): Transaction | "none" | "unclear" {
  if (!jobs.some(({ id }) => id === job.id)) return "unclear";
  const fits = (one: AccountJob, two: Transaction): boolean => at(two) >= at(one) && at(two) - at(one) <= withinMs;
  // Everything that can affect the answer: jobs and transactions joined by a possible pair, however far.
  const [near, money] = [new Set([job.id]), new Set<Transaction>()];
  for (let size = 0; size !== near.size + money.size; ) {
    size = near.size + money.size;
    for (const two of all) if (jobs.some((one) => near.has(one.id) && fits(one, two))) money.add(two);
    for (const one of jobs) if ([...money].some((two) => fits(one, two))) near.add(one.id);
  }
  if (money.size === 0) return "none";
  if (near.size !== money.size) return "unclear";

  let ours: Transaction | undefined;
  let open = jobs.filter(({ id }) => near.has(id));
  let left = [...money];
  // Any of them will do.
  if (areAllAlike(open, left, fits)) return left[0] ?? "unclear";
  // It goes on after ours is found. If the rest can't pair up, something is missing, and ours was only a guess.
  while (open.length > 0) {
    const pair = onlyPair(open, left, fits);
    if (!pair) return "unclear";
    const [one, two] = pair;
    if (one.id === job.id) ours = two;
    open = open.filter((each) => each !== one);
    left = left.filter((each) => each !== two);
  }
  return ours ?? "unclear";
}

/** Two that can only go together. If nobody has a single partner, there is more than one way to pair them all. */
function onlyPair(jobs: readonly AccountJob[], all: readonly Transaction[], fits: (one: AccountJob, two: Transaction) => boolean): [AccountJob, Transaction] | undefined {
  for (const one of jobs) {
    const [two, ...more] = all.filter((each) => fits(one, each));
    if (two && more.length === 0) return [one, two];
  }
  for (const two of all) {
    const [one, ...more] = jobs.filter((each) => fits(each, two));
    if (one && more.length === 0) return [one, two];
  }
  return undefined;
}

export const isRefused = (status: string): boolean => /^(?:nsfw|ip_detected|content_policy|content_moderation|moderated|safety_filter)$/.test(status);
export const isFailed = (status: string): boolean => isRefused(status) || /^(failed|cancell?ed|error)$/.test(status);
