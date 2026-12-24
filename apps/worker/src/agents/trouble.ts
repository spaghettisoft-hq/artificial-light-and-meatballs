import { AgentError, TOOL_NAMES, type Vendor } from "./types.ts";

const LIMIT = /usage limit|limit reached|hit your limit|out of (extra )?usage|quota|rate.?limit|too many requests|\b429\b|resource.?exhausted/i;
const SIGN_IN = /not (logged|signed) in|log ?in again|please run \/login|\/login|unauthori[sz]ed|authentication|invalid api key|oauth token|\b401\b|sign in/i;

/** Turns whatever a tool said into one plain sentence and what kind of trouble it is. */
export function troubleFrom(vendor: Vendor, said: string, resetsAt?: Date): AgentError {
  const name = TOOL_NAMES[vendor];
  const cause = said.trim().slice(-600);
  if (LIMIT.test(said)) {
    const until = resetsAt ? ` until ${resetsAt.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}` : " for now";
    return new AgentError("limit", `${name} has used up its subscription${until}.`, { cause, until: resetsAt });
  }
  if (SIGN_IN.test(said)) return new AgentError("signIn", `${name} isn't signed in on the worker's Mac. Sign in there and try again.`, { cause });
  return new AgentError("broken", `${name} stopped before it finished.`, { cause });
}
