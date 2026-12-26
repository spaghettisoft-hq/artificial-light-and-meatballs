import type { DataOf, Recipe } from "../../../web/src/protocol/index.ts";
import type { Moderation } from "../../../web/src/protocol/kinds.ts";
import { JobError } from "../job.ts";

/** A file a recipe refers to, ready to send. `role` is the provider's own word for what it is used as. */
export type Reference = { assetId: string; path: string; role: string };
export type Order = { recipe: Recipe; references: readonly Reference[] };

/**
 * How a job at a provider is doing. A refusal over the content is a normal end, `failed` or `refunded`, with
 * `why` in plain words and `moderation` for what its filter had against it. Nobody sends such a job again by itself. `chargedCenticredits` comes from the provider's own records, after refunds. Without
 * it nobody can say what the job cost, so only the director can settle it.
 */
export type Standing =
  | { state: "running"; message: string; fraction?: number }
  | { state: "succeeded"; chargedCenticredits?: number }
  | { state: "failed" | "refunded"; why: string; chargedCenticredits?: number; moderation?: Moderation };

export type Made = {
  path: string;
  mime: string;
  rights: DataOf<"asset">["rights"];
  /** Where it came from and what the plan it was made on allows. */
  rightsNote: string;
};

/** Somebody who makes pictures, clips or sound for credits. Everything outside `src/providers` sees only this. */
export type Provider = {
  /** As it is spelled in recipes and approvals. */
  name: string;
  /** Asks what an order costs, in centicredits. It may send the files, so the policy check comes first. */
  quote: (order: Order, signal: AbortSignal) => Promise<number>;
  /** What is left on the account, in centicredits. Free to ask. */
  balance?: (signal: AbortSignal) => Promise<number>;
  /** Waits until another job may go, for a provider that needs some room between two of them. */
  ready?: (signal: AbortSignal) => Promise<void>;
  /**
   * The one call that costs money. Returns the provider's id for the job. Throws `NotSent` only when the
   * provider certainly has nothing. Any other error means it may have the job.
   */
  submit: (order: Order) => Promise<string>;
  poll: (id: string, signal: AbortSignal) => Promise<Standing>;
  /** Puts what a finished job made in `folder`. */
  fetch: (id: string, folder: string, signal: AbortSignal) => Promise<Made>;
  /** Asks the provider to stop. False when it can't, and then the job may still finish and cost. */
  cancel: (id: string) => Promise<boolean>;
};

/** The provider said no, or was never asked. Nothing was charged. */
export class NotSent extends JobError {
  override name = "NotSent";
  /** Its filter turned it down, and would turn the same down again. */
  readonly moderation: Moderation | undefined;
  constructor(message: string, { moderation, ...options }: ErrorOptions & { moderation?: Moderation | undefined } = {}) {
    super(message, options);
    this.moderation = moderation;
  }
}

/** Whoever makes Happy Wan takes a clip to follow or a first and a last frame, and turns down a job that has both. */
const NEVER_BOTH = /happy_?wan/i;
const isClip = (role: string): boolean => /video/.test(role);
const isFrame = (role: string): boolean => /^(?:start_image|end_image|first_frame|last_frame)/.test(role);

/** Refuses what a model is known to turn down, before anything is uploaded for it. */
export function checkRoles({ recipe, references }: Order): void {
  if (!NEVER_BOTH.test(recipe.model)) return;
  const roles = references.map(({ role }) => role);
  if (roles.some(isClip) && roles.some(isFrame)) throw new NotSent("Happy Wan follows a clip or starts and ends on a picture, and can't do both at once. Leave one of them out.");
}

/** Rounds up, so ALM never sets aside less than the provider said. */
export const toCenticredits = (credits: number): number => Math.ceil(Number((credits * 100).toFixed(6)));
