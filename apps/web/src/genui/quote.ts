import { z } from "zod";
import { type Booking, priceIn } from "../production/booking";
import { modelNamed, PROVIDER } from "../production/models/models";
import { modelFor } from "../production/recipe";
import { providerName } from "../production/standing";
import type { DataOf } from "../protocol";
import { quoteRequest } from "../protocol/wire";
import type { Store } from "../store";

const quoted = z.object({ items: quoteRequest.shape.items });

/** What the studio knows about a price. All of it is from the store. */
export type Quoted = {
  projectId: string;
  provider: string;
  /** Without one it is still being asked for, or there is none. */
  centicredits?: number | undefined;
  /** It is the most that may go, because somebody asked for an approval. */
  isCap: boolean;
  /** Why it can't be bought from here. */
  why?: string | undefined;
  shots: number;
  lines: number;
  isStills: boolean;
  /** The film isn't on this page yet, and without it nothing can be priced again. */
  isAway: boolean;
};

const STANDING: Record<DataOf<"approval">["status"], string | undefined> = {
  requested: undefined,
  approved: "You said yes to this.",
  declined: "You said no to this.",
  expired: "This request ran out.",
  spent: "This is spent.",
};

export function quotedIn(store: Store, quoteId: string): Quoted | undefined {
  const approval = store.get("approval", quoteId);
  if (approval?.projectId) {
    const { provider, capCenticredits, shotIds, beatIds = [], status } = approval.data;
    return { projectId: approval.projectId, provider, centicredits: capCenticredits, isCap: true, why: STANDING[status], shots: shotIds.length, lines: beatIds.length, isStills: false, isAway: isAway(store, shotIds, beatIds) };
  }
  const order = orderIn(store, quoteId);
  if (!order) return undefined;
  const { job, projectId, provider, takes, lines, isStills } = order;
  const { status, error } = job.data;
  const isOver = status !== "queued" && status !== "running";
  const price = status === "succeeded" ? priceIn(job) : undefined;
  return {
    projectId, provider, centicredits: price?.total, isCap: false, shots: takes.size, lines: lines.size, isStills,
    // It asks again before anything is bought, and Production asks whoever each shot goes to by now.
    why: price && !isFrom(store, order) ? `Production can’t buy from ${providerName(provider)} yet.` : price || !isOver ? undefined : (error ?? "There is no price for this."),
    isAway: isAway(store, [...takes.keys()], [...lines.keys()]),
  };
}

/** Whether Production would still ask the same provider for these. Drawings and voices are always from the one with the catalogue. */
function isFrom(store: Store, { provider, takes, isStills }: Pick<NonNullable<ReturnType<typeof orderIn>>, "provider" | "takes" | "isStills">): boolean {
  if (isStills || takes.size === 0) return provider === PROVIDER;
  return [...takes.keys()].every((id) => {
    const shot = store.get("shot", id);
    return shot ? modelFor(store, shot).model.provider === provider : provider === PROVIDER;
  });
}

const isAway = (store: Store, shotIds: readonly string[], beatIds: readonly string[]): boolean => shotIds.some((id) => !store.get("shot", id)) || beatIds.some((id) => !store.get("beat", id));

/** What a quote was asked for, or nothing when it can’t be asked for again from here. */
function orderIn(store: Store, quoteId: string) {
  const job = store.get("job", quoteId);
  if (job?.data.type !== "quote" || !job.projectId) return undefined;
  const items = quoted.safeParse(job.data.input).data?.items ?? [];
  const provider = items[0]?.recipe.provider;
  // Prices of two providers may be in two currencies, so nobody can say what both cost together.
  if (!provider || items.some(({ recipe }) => recipe.provider !== provider)) return undefined;
  const takes = new Map<string, number>();
  const lines = new Map<string, string>();
  for (const item of items) {
    if ("shotId" in item) takes.set(item.shotId, (takes.get(item.shotId) ?? 0) + 1);
    else if (typeof item.recipe.params.voice_id === "string") lines.set(item.beatId, item.recipe.params.voice_id);
    else return undefined;
  }
  const isStills = items.every((item) => "shotId" in item && modelNamed(item.recipe.model)?.makes === "image");
  return { job, projectId: job.projectId, provider, takes, lines, isStills };
}

/**
 * Opens ALM's own question about the money for this. It asks for the price again, because the film may have changed
 * since, and only the director's yes there spends anything.
 */
export function review(store: Store, booking: Booking, quoteId: string): void {
  if (store.get("approval", quoteId)) return booking.open({ approvalId: quoteId });
  const order = orderIn(store, quoteId);
  if (!order || !isFrom(store, order)) return;
  const { takes, lines, isStills } = order;
  const ids = [...takes.keys()];
  if (lines.size === 0 && !isStills && [...takes.values()].some((many) => many > 1)) booking.plan(ids, takes);
  else booking.choose(ids, lines, isStills);
  booking.open("price");
}
