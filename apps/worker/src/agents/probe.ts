import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolName } from "../providers/registry.ts";
import type { Limits } from "../providers/types.ts";
import { startChild } from "./child.ts";
import type { Standing } from "./standing.ts";
import { asAgentError } from "./trouble.ts";
import { AgentError } from "./types.ts";

/** Whether somebody is signed in to a command line tool. `isSignedIn` must not use any of the subscription. */
export async function probeTool(id: string, { signal, folder }: { signal: AbortSignal; folder: string | undefined }, isSignedIn: (limits: Limits) => Promise<boolean>): Promise<Standing> {
  const own = folder ?? (await mkdtemp(join(tmpdir(), "alm-probe-")));
  const standing = (state: Standing["state"], says: string, until?: Date): Standing => ({ state, says, until: until?.toISOString() ?? null, checkedAt: new Date().toISOString() });
  try {
    if (!(await isSignedIn({ folder: own, signal }))) throw new AgentError("signIn", `${toolName(id)} isn't signed in on the worker's Mac.`);
    return standing("ready", `${toolName(id)} works.`);
  } catch (error) {
    // Whoever stopped it learns nothing about the tool.
    signal.throwIfAborted();
    const { trouble, message, until } = asAgentError(error, id);
    return standing(trouble === "slow" ? "broken" : trouble, message, until);
  } finally {
    if (!folder) await rm(own, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Runs a tool to its end and says how it went. */
export async function runTool(command: string, args: readonly string[], limits: Limits): Promise<{ code: number | null; said: string }> {
  await using child = startChild({ command, args, ...limits });
  child.endInput();
  for await (const _ of child.lines);
  return child.closed;
}
