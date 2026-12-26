import type { ModelRunner } from "../providers/types.ts";
import type { Vendor } from "../providers/legacy.ts";

/** `provider` is an id in `providers/registry.json`. A model from the API still comes with a `vendor`, and `providers/legacy.ts` knows who that is. */
export type Model = { model: string; effort: "low" | "medium" | "high" } & ({ provider: string; vendor?: never } | { vendor: Vendor; provider?: never });

export type Ask = {
  model: Model;
  /** Who the agent is and how it works. */
  role: string;
  prompt: string;
  /** Pictures on this disk to look at. */
  images?: readonly string[];
  /** The shape the answer has to have, as JSON Schema. Without it the answer is plain words. */
  schema?: object;
  /** The address of ALM's tools. Without it the agent has no tools at all. */
  tools?: string;
  /** Everything said so far, each time there is more. */
  onText?: (soFar: string) => void;
};

/** One run of one tool, in an empty folder of its own. It answers with the final text. */
export type Runner = ModelRunner["run"];

/** What a question in an open conversation can bring along, and who listens while it is answered. */
export type Asking = {
  images?: readonly { mimeType: string; data: string }[];
  /** Everything it said so far, one text before, between and after its tools. */
  onText?: (blocks: readonly string[]) => void;
  /** It starts on this one now. */
  onBegin?: () => void;
  patienceMs?: number;
};

/** Somebody asked again about the same thing, so nobody waits for this answer. */
export class Overtaken extends Error {
  override name = "Overtaken";
}

/**
 * limit     the subscription is used up for now
 * signIn    nobody is signed in
 * slow      it took too long
 * broken    anything else, and the only one worth a second try
 */
export type Trouble = "limit" | "signIn" | "slow" | "broken";

/** An agent that didn't finish. `message` is a plain sentence for the director. */
export class AgentError extends Error {
  override name = "AgentError";
  readonly trouble: Trouble;
  /** When a limit ends, if the tool said so. */
  readonly until: Date | undefined;
  constructor(trouble: Trouble, message: string, options?: ErrorOptions & { until?: Date | undefined }) {
    super(message, options);
    this.trouble = trouble;
    this.until = options?.until;
  }
}

/** A model on this machine that can only read was shown a picture. The program it runs in is fine, and so is every question without one. */
export class CantSee extends AgentError {
  override name = "CantSee";
}
