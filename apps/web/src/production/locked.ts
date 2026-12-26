import * as z from "zod/mini";
import type { Recipe } from "../protocol";
import { recipe } from "../protocol/kinds";
import { quoteRequest, quoteResult } from "../protocol/wire";
import type { Reader } from "../store/reader";
import { shotName, shotTitle } from "./read";

const items = z.object({ items: quoteRequest.shape.items });
type Item = z.infer<typeof items>["items"][number];
const hashes = z.optional(z.record(z.string(), z.string()));
const paidWork = z.object({ quoteId: z.string(), recipe, shotId: z.optional(z.string()), beatId: z.optional(z.string()), referenceHashes: hashes });
export type Bought = z.infer<typeof paidWork>;
const NOTHING: readonly Item[] = [];

/** What a price was asked for, as the studio has it. Nothing on the page can change it any more. */
export const quoteItems = (store: Reader, quoteId: string): readonly Item[] => items.safeParse(store.get("job", quoteId)?.data.input).data?.items ?? NOTHING;

/** Every take and voice that came of a price or a request, whatever became of it. */
const workOf = (store: Reader, isIts: (work: { quoteId: string; approvalId: string | undefined }) => boolean) =>
  store.list("job").flatMap(({ data }) => {
    const work = data.type === "generate" ? paidWork.safeParse(data.input).data : undefined;
    return work && isIts({ quoteId: work.quoteId, approvalId: data.paid?.approvalId }) ? [work] : [];
  });

/** Whether somebody asked to buy with this price already. It buys its takes only once. */
export const isBought = (store: Reader, quoteId: string): boolean => workOf(store, (work) => work.quoteId === quoteId).length > 0;

/** One thing that is bought, word for word and file by file as it was priced and as it will be sent. */
export type Locked = { id: string; name: string; recipe: Recipe; shotId?: string | undefined; /** The SHA-256 of each file that goes out, by its asset. The worker sends these or nothing. */ hashes?: Readonly<Record<string, string>> | undefined; /** How many of the same. */ times: number };

function lockedOf(store: Reader, all: readonly { recipe: Recipe; shotId?: string | undefined; beatId?: string | undefined; referenceHashes?: Record<string, string> | undefined }[]): Locked[] {
  const found = new Map<string, Locked>();
  for (const { recipe: { costCenticredits: _, ...sent }, shotId, beatId, referenceHashes } of all) {
    const id = JSON.stringify([shotId, beatId, sent, referenceHashes]);
    const known = found.get(id);
    const shot = store.get("shot", shotId);
    const name = shot ? [shotName(store, shot), shotTitle(store, shot)].filter(Boolean).join(" · ") : beatId ? "A line" : "A shot";
    found.set(id, { id, name, recipe: sent, shotId, ...(referenceHashes && { hashes: referenceHashes }), times: (known?.times ?? 0) + 1 });
  }
  return [...found.values()];
}

/** What a price is for, from the quote's own job. */
export function lockedIn(store: Reader, quoteId: string | undefined): Locked[] {
  if (quoteId === undefined) return [];
  const priced = quoteResult.safeParse(store.get("job", quoteId)?.data.result).data?.referenceHashes;
  return lockedOf(store, quoteItems(store, quoteId).map((item, index) => ({ ...item, referenceHashes: priced?.[index] })));
}

/** Every take and voice that a request buys. They wait for the director's yes. */
export const boughtWith = (store: Reader, approvalId: string): Bought[] => workOf(store, (work) => work.approvalId === approvalId);

/** The same, once for each that is different. */
export const lockedFor = (store: Reader, approvalId: string): Locked[] => lockedOf(store, boughtWith(store, approvalId));
