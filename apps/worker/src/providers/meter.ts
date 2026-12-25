import * as z from "zod/mini";
import { AgentError } from "../agents/types.ts";
import { type Http, Refused } from "../http.ts";
import { detail, log } from "../log.ts";
import { idFrom } from "../writes.ts";

/** How a call that costs something ended. `unknown` is for whatever may have reached the provider and has no bill. */
export type Bill = { outcome: "charged"; actualHundredths: number } | { outcome: "notSent" | "unknown" };

/** The money that is set aside for one call. It ends once. */
export type Charge = { settle: (bill: Bill) => Promise<void> };

/**
 * Which call of which job this is. `step` names it within the job, the same way each time the job runs, because nobody
 * knows whether a worker that went away had sent it. `attempt` is the job's own.
 */
export type Call = { jobId: string; attempt: number; step: string };

/** ALM said no before anything was sent. It is for the director to hear, so nobody else is asked instead. */
export class MeterRefused extends AgentError {
  override name = "MeterRefused";
  /** As in `docs/protocol.md`. */
  readonly code: string;
  constructor(code: string, message: string, options?: ErrorOptions) {
    super("limit", message, options);
    this.code = code;
  }

  /** Whether the month has no room. Any other no is about this one call, and the provider would still answer the next. */
  get isAboutCap(): boolean {
    return CAP_CODES.has(this.code);
  }
}

/** Whoever counts what is spent at the providers that are paid by use. */
export type Meter = {
  /** Sets the most that one call can cost aside, or throws. Call the provider only after this, and once. */
  reserve: (provider: string, estimateHundredths: number, call: Call, signal: AbortSignal) => Promise<Charge>;
};

const CAP_CODES: ReadonlySet<string> = new Set(["needs_approval", "cap_reached"]);
/** How long a bill is worth waiting out a restart of ALM for. Without one the estimate stays set aside, which is safe. */
const PATIENCE_MS = 60_000;

/** The meter in ALM. It has the caps, and adds up every call of the month. */
export function meterAt(http: Http): Meter {
  /** ALM can't tell a second call by the same name from the first one asked for again, and would say yes. */
  const asked = new Set<string>();
  return {
    async reserve(provider, estimateHundredths, { jobId, attempt, step }, signal) {
      const chargeId = idFrom(jobId, `metered/${provider}/${step}`);
      const once = `${chargeId}/${attempt}`;
      if (asked.has(once)) throw new MeterRefused("already_sent", "This was already asked once, so ALM won't pay for it again by itself.");
      asked.add(once);
      const path = `/api/providers/${encodeURIComponent(provider)}/metered`;
      const send = (step: string, json: object, call: { signal?: AbortSignal }): Promise<unknown> =>
        http.json(z.unknown(), `${path}/${step}`, { method: "POST", json: { chargeId, attempt, ...json }, patienceMs: PATIENCE_MS, ...call });
      // The job may be over by now, and its bill is wanted all the same.
      const settle = async (bill: Bill): Promise<void> => {
        await send("settle", bill, {}).catch((error: unknown) => {
          log("a call has no bill, so what was set aside for it stays so", { provider, chargeId, outcome: bill.outcome, error: detail(error) });
        });
      };
      try {
        await send("reserve", { estimateHundredths }, { signal });
      } catch (error) {
        // The same question may have got a yes that was lost. Nothing was sent, and only this worker knows that.
        const no = error instanceof Refused ? new MeterRefused(error.code, error.message, { cause: error }) : undefined;
        if (!no || no.isAboutCap) void send("settle", { outcome: "notSent" }, {}).catch(() => undefined);
        throw no ?? error;
      }
      return { settle };
    },
  };
}

/** Without somebody who counts, nothing that costs money is called. */
const NOBODY: Meter = {
  reserve: async () => {
    throw new AgentError("broken", "Nobody is counting what this costs, so nothing was sent.");
  },
};
let source = NOBODY;

/** The one place adapters ask before they spend. */
export const meter: Meter = { reserve: (provider, estimate, call, signal) => source.reserve(provider, estimate, call, signal) };

/** Says who counts. Call what it returns to take that back. */
export function useMeter(from: Meter): () => void {
  source = from;
  return () => {
    if (source === from) source = NOBODY;
  };
}
