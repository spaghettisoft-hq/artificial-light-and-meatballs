/** The companies whose command line tools are signed in on this Mac, each with its own subscription. */
export type Vendor = "anthropic" | "openai" | "google";

export type Model = { vendor: Vendor; model: string; effort: "low" | "medium" | "high" };

/** What people call each vendor's tool, here and in messages. */
export const TOOL_NAMES: Readonly<Record<Vendor, string>> = { anthropic: "Claude", openai: "Codex", google: "Antigravity" };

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
export type Runner = (ask: Ask, run: { folder: string; signal: AbortSignal }) => Promise<string>;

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
