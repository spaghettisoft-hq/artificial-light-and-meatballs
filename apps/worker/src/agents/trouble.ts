import { CommandTooLong } from "../../../../engines/process.ts";
import { toolName } from "../providers/registry.ts";
import { AgentError } from "./types.ts";

const LIMIT = /usage limit|limit reached|hit your limit|out of (extra )?usage|quota|rate.?limit|too many requests|\b429\b|resource.?exhausted/i;
const SIGN_IN = /not (logged|signed) in|log ?in again|please run \/login|\/login|unauthori[sz]ed|authentication|invalid api key|oauth token|\b401\b|sign in/i;

/** Turns whatever a tool said into one plain sentence and what kind of trouble it is. */
export function troubleFrom(provider: string, said: string, resetsAt?: Date): AgentError {
  const name = toolName(provider);
  const cause = said.trim().slice(-600);
  if (LIMIT.test(said)) {
    const until = resetsAt ? ` until ${resetsAt.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}` : " for now";
    return new AgentError("limit", `${name} has used up its subscription${until}.`, { cause, until: resetsAt });
  }
  if (SIGN_IN.test(said)) return new AgentError("signIn", `${name} isn't signed in on the worker's Mac. Sign in there and try again.`, { cause });
  return new AgentError("broken", `${name} stopped before it finished.`, { cause });
}

/** Whatever went wrong while a tool ran, in the same words. */
export function asAgentError(error: unknown, provider: string): AgentError {
  if (error instanceof AgentError) return error;
  if (error instanceof CommandTooLong) return new AgentError("broken", error.message, { cause: error });
  if (error instanceof Error && "code" in error && error.code === "ENOENT") {
    return new AgentError("signIn", `${toolName(provider)} isn't installed on the worker's Mac.`, { cause: error });
  }
  return new AgentError("broken", `${toolName(provider)} stopped before it finished.`, { cause: error });
}
