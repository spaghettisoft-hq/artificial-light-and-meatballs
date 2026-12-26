import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { ReadableStream } from "node:stream/web";
import * as z from "zod/mini";
import catalogue from "../../../../web/src/production/models/catalogue.json" with { type: "json" };
import { type Made as File, NotSent, type Order, type Provider, type Standing, toCenticredits } from "../provider.ts";
import { isFailed, isRefused, REFUND_WITHIN_MS, refundOf, SPEND_WITHIN_MS, spentOn, type Transaction, transactions } from "./charge.ts";
import { moderationOf } from "../moderation.ts";
import { type Cli, CliError, provenRefusal, refusal } from "./cli.ts";
import { checkOrder, orderArgs } from "./order.ts";

const job = z.object({
  id: z.string(),
  status: z.string(),
  created_at: z.string(),
  display_name: z.string(),
  job_type: z.optional(z.string()),
  result_url: z.nullish(z.string()),
});
const account = z.object({ credits: z.number() });
const price = z.object({ credits: z.number().check(z.nonnegative()) });
const uploaded = z.object({ id: z.string() });

/** A quote and the job that follows it send the same files. After this they are sent again. */
const UPLOAD_LASTS_MS = 3_600_000;
const SUBMIT_MS = 90_000;
/**
 * How long after one job the next may go. A charge comes within `SPEND_WITHIN_MS` of its job, so with more
 * room than that between two jobs, each charge can only be for one of them.
 */
const APART_MS = SPEND_WITHIN_MS + 1_000;
const PAGE = 100;
const MOST_PAGES = 20;
const REFUND_PATIENCE_MS = 180_000;
const CHARGE_PATIENCE_MS = 20_000;

export type Options = { cli: Cli; now?: () => number; wait?: (ms: number, signal: AbortSignal) => Promise<unknown> };
const waitFor = (ms: number, signal: AbortSignal): Promise<unknown> => sleep(ms, undefined, { signal });

/** Higgsfield, through its CLI. It has no way to stop a job and never says how far along one is. */
export function higgsfield({ cli, now = Date.now, wait = waitFor }: Options): Provider {
  const uploads = new Map<string, { id: Promise<string>; at: number }>();
  /** When this worker first saw a job over, for how long a charge or a refund may still take. */
  const overSince = new Map<string, number>();
  /** When the last job went. Another worker's jobs aren't known here, and then a charge may turn out unclear. */
  let sentAt = Number.NEGATIVE_INFINITY;

  async function upload(path: string): Promise<string> {
    const known = uploads.get(path);
    if (known && now() - known.at < UPLOAD_LASTS_MS) return known.id;
    const id = cli(["upload", "create", path], { timeoutMs: 600_000 }).then((said) => uploaded.parse(said).id);
    uploads.set(path, { id, at: now() });
    id.catch(() => uploads.delete(path));
    return id;
  }

  /** Files go first, on their own, so the call that costs money is as short as it can be. */
  async function argsOf(order: Order): Promise<string[]> {
    checkOrder(order);
    const sent = order.references.map(async ({ assetId, path }) => [assetId, await upload(path)] as const);
    return orderArgs(order, new Map(await Promise.all(sent)));
  }

  /** Whatever the CLI refuses before anything was sent, in plain words. */
  async function asking<T>(work: Promise<T>): Promise<T> {
    return work.catch((error: unknown) => {
      throw refusal(error) ?? error;
    });
  }

  /**
   * The account's own records, from `beforeMs` before a job until now. Transactions first, so each one's job is
   * in the list. No jobs at all come back when the list can't reach that far, because one that matters may be
   * missing. It has no second page, so it asks only for the same kind of job.
   */
  async function recordsFor(found: z.infer<typeof job>, beforeMs: number, signal: AbortSignal) {
    const since = Date.parse(found.created_at) - beforeMs;
    const money: Transaction[] = [];
    let isMoneyWhole = false;
    let cursor: string | undefined;
    for (let page = 0; page < MOST_PAGES && !isMoneyWhole; page++) {
      const args = ["account", "transactions", "--size", String(PAGE), ...(cursor ? ["--cursor", cursor] : [])];
      const { items, cursor: next } = transactions.parse(await cli(args, { signal }));
      money.push(...items);
      const oldest = items.at(-1);
      isMoneyWhole = !next || !oldest || Date.parse(oldest.created_at) < since;
      cursor = next ?? undefined;
    }
    const makes = catalogue.find(({ id }) => id === found.job_type)?.makes;
    const jobs = z.array(job).parse(await cli(["generate", "list", "--size", String(PAGE), ...(makes ? [`--${makes}`] : [])], { signal }));
    const last = jobs.at(-1);
    const isListWhole = jobs.length < PAGE || (last !== undefined && Date.parse(last.created_at) < since);
    return { money, jobs: isMoneyWhole && isListWhole ? jobs : [] };
  }

  async function standingOf(found: z.infer<typeof job>, signal: AbortSignal): Promise<Standing> {
    const { status, id } = found;
    if (status !== "completed" && !isFailed(status)) {
      return { state: "running", message: /queue|wait|pend/.test(status) ? "In line at Higgsfield" : "Rendering at Higgsfield" };
    }
    if (!overSince.has(id)) overSince.set(id, now());
    const waited = now() - (overSince.get(id) ?? 0);
    const near = await recordsFor(found, SPEND_WITHIN_MS, signal);
    const spent = spentOn(found, near.jobs, near.money);
    if (spent === undefined && waited < CHARGE_PATIENCE_MS) return { state: "running", message: "Checking what it cost" };
    if (status === "completed") return { state: "succeeded", ...(spent !== undefined && { chargedCenticredits: spent }) };

    const why = isRefused(status)
      ? "Higgsfield's content filter refused this one. Change the prompt or the picture."
      : "Higgsfield couldn't finish this one.";
    const moderation = isRefused(status) ? (moderationOf(status) ?? "safety_filter") : undefined;
    const refused = moderation && { moderation };
    if (spent === undefined) return { state: "failed", why, ...refused };
    // A refund can be a day late, so any failure of the day before may be the one it is for.
    const day = await recordsFor(found, REFUND_WITHIN_MS, signal);
    const back = refundOf(found, day.jobs, day.money);
    if (typeof back === "number") return { state: "refunded", why: `${why} It gave the credits back.`, chargedCenticredits: Math.max(0, spent - back), ...refused };
    if (waited < REFUND_PATIENCE_MS) return { state: "running", message: "Waiting for the credits to come back" };
    if (back === "unclear") return { state: "failed", why, ...refused };
    return { state: "failed", why: `${why} It kept the credits.`, chargedCenticredits: spent, ...refused };
  }

  return {
    name: "higgsfield",
    async quote(order, signal) {
      const args = await asking(argsOf(order));
      return toCenticredits(price.parse(await asking(cli(["generate", "cost", ...args], { signal }))).credits);
    },
    async balance(signal) {
      // Rounded down, so ALM never says there is more than there is.
      return Math.floor(account.parse(await cli(["account", "status"], { signal })).credits * 100);
    },
    async ready(signal) {
      const left = sentAt + APART_MS - now();
      if (left > 0) await wait(left, signal);
    },
    async submit(order) {
      const args = await asking(argsOf(order)).catch((error: unknown) => {
        throw error instanceof NotSent ? error : new NotSent("The pictures for this one couldn't be sent to Higgsfield.", { cause: error });
      });
      try {
        const id = onlyId(await cli(["generate", "create", ...args], { timeoutMs: SUBMIT_MS }));
        if (!id) throw new Error("Higgsfield took the job but didn't say which one it is.");
        return id;
      } catch (error) {
        // It can take the job, say its id and then fail at something else. The id is what counts.
        const id = error instanceof CliError ? onlyId(error.out, args) : undefined;
        if (id) return id;
        throw provenRefusal(error) ?? error;
      } finally {
        sentAt = now();
      }
    },
    async poll(id, signal) {
      return standingOf(job.parse(await cli(["generate", "get", id], { signal })), signal);
    },
    async fetch(id, folder, signal): Promise<File> {
      const { result_url: url, display_name: model, created_at: made } = job.parse(await cli(["generate", "get", id], { signal }));
      if (!url) throw new Error("Higgsfield finished without a file.");
      const response = await fetch(url, { signal });
      if (!response.ok || !response.body) throw new Error(`Higgsfield's file answered ${response.status}.`);
      const mime = mimeOf(response.headers.get("content-type"), new URL(url).pathname);
      const path = join(folder, `take.${mime.split("/")[1]}`);
      await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(path));
      return { path, mime, rights: "cleared", rightsNote: `Made with ${model} on Higgsfield, ${made.slice(0, 10)}.` };
    },
    cancel: () => Promise.resolve(false),
  };
}

const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const IS_UUID = new RegExp(`^${UUID}$`, "i");
/** An id in text that broke off: one that a job's field names, or one that starts a bare answer or list. */
const NAMED = new RegExp(`(?:"(?:id|job_id)"\\s*:\\s*|^\\s*\\[?\\s*)"?(${UUID})\\b`, "gi");

/** The one job id in the CLI's answer, without the ids that went out. Any other id in it, such as a request's, is not one. */
function onlyId(said: unknown, sent: readonly string[] = []): string | undefined {
  const found = typeof said === "string" ? idsInText(said) : jobIds(said);
  const ids = new Set(found.map((id) => id.toLowerCase()).filter((id) => !sent.includes(id)));
  const [id] = ids;
  return ids.size === 1 ? id : undefined;
}

function idsInText(text: string): string[] {
  try {
    return jobIds(JSON.parse(text));
  } catch {
    // What is left of a longer list may hold a second id, and then neither is certain.
    const all = text.match(new RegExp(UUID, "gi")) ?? [];
    return all.length === 1 ? [...text.matchAll(NAMED)].flatMap(([, id]) => id ?? []) : [];
  }
}

/** The ids in the answer to a new job: one, a list, or an object around either. */
function jobIds(said: unknown): string[] {
  if (Array.isArray(said)) return said.flatMap(jobIds);
  if (typeof said === "string") return IS_UUID.test(said) ? [said] : [];
  if (typeof said !== "object" || said === null) return [];
  const fields = new Map<string, unknown>(Object.entries(said));
  // The `id` of an error is the error's own.
  const names = fields.has("error") ? ["job_id", "job_ids"] : ["id", "job_id", "ids", "job_ids", "jobs"];
  return names.flatMap((name) => jobIds(fields.get(name)));
}

const MIMES: Readonly<Record<string, string>> = {
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  webp: "image/webp", mp3: "audio/mpeg", wav: "audio/wav",
};

function mimeOf(header: string | null, path: string): string {
  const told = header?.split(";")[0]?.trim() ?? "";
  if (/^(video|image|audio)\//.test(told)) return told;
  const found = MIMES[path.split(".").at(-1)?.toLowerCase() ?? ""];
  if (!found) throw new Error("Higgsfield sent a kind of file ALM doesn't know.");
  return found;
}
