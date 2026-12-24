import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { CommandTooLong } from "../../../../engines/process.ts";
import { detail, log } from "../log.ts";
import { antigravity } from "./antigravity.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { findJson, parsePartial } from "./partial.ts";
import { note } from "./standing.ts";
import { AgentError, type Ask, type Runner, TOOL_NAMES, type Vendor } from "./types.ts";

const runners: Readonly<Record<Vendor, Runner>> = { anthropic: claude, openai: codex, google: antigravity };

export type Limits = {
  /** A folder that goes away with the job. Each run gets an empty one inside it. */
  folder: string;
  signal: AbortSignal;
  minutes: number;
  /** Whether a run that broke may start over. By default it may. */
  mayRetry?: () => boolean;
};

/** Asks an agent and waits for plain words. */
export async function askWords(ask: Omit<Ask, "schema">, limits: Limits): Promise<string> {
  return attempt(ask, limits, (text) => {
    if (!text.trim()) throw new AgentError("broken", `${TOOL_NAMES[ask.model.vendor]} finished without saying anything.`);
    return text.trim();
  });
}

type ShapedAsk<S extends z.ZodMiniType> = Omit<Ask, "schema" | "onText"> & {
  shape: S;
  /** What has arrived so far, half-written strings and all. Read it with care. */
  onPart?: (part: unknown) => void;
  /** Says what is wrong with an answer that has the right shape, so the agent can fix it. */
  check?: (answer: z.infer<S>) => string | undefined;
};

/** Asks an agent for an answer with this shape. */
export async function askFor<S extends z.ZodMiniType>({ shape, onPart, check, ...ask }: ShapedAsk<S>, limits: Limits): Promise<z.infer<S>> {
  const { $schema: _, ...schema } = z.toJSONSchema(shape);
  const onText = onPart && ((text: string) => onPart(parsePartial(text)));
  return attempt({ ...ask, schema, ...(onText && { onText }) }, limits, (text) => {
    const read = shape.safeParse(findJson(text));
    const wrong = read.success ? check?.(read.data) : z.prettifyError(read.error);
    if (wrong !== undefined || !read.success) throw new WrongAnswer(TOOL_NAMES[ask.model.vendor], wrong ?? "");
    return read.data;
  });
}

/** An answer that can't be used. The second try hears why. */
class WrongAnswer extends AgentError {
  readonly why: string;
  constructor(name: string, why: string) {
    super("broken", `${name} answered with something ALM can't use.`, { cause: why });
    this.why = why;
  }
}

async function attempt<T>(ask: Ask, limits: Limits, read: (text: string) => T): Promise<T> {
  const about = { model: ask.model.model, effort: ask.model.effort };
  for (let tries = 1, prompt = ask.prompt; ; tries++) {
    const started = performance.now();
    try {
      const answer = read(await runOnce({ ...ask, prompt }, limits));
      note(ask.model.vendor);
      log("an agent answered", { ...about, ms: Math.round(performance.now() - started) });
      return answer;
    } catch (error) {
      limits.signal.throwIfAborted();
      log("an agent failed", { ...about, tries, ms: Math.round(performance.now() - started), error: detail(error) });
      const failure = asAgentError(error, ask.model.vendor);
      // An answer ALM can't use is still an answer.
      note(ask.model.vendor, failure instanceof WrongAnswer ? undefined : failure);
      if (failure.trouble !== "broken" || tries === 2 || limits.mayRetry?.() === false) throw failure;
      if (failure instanceof WrongAnswer) prompt = `${ask.prompt}\n\nYour last answer could not be used: ${failure.why}\nAnswer again, in full.`;
    }
  }
}

async function runOnce(ask: Ask, { folder: parent, signal, minutes }: Limits): Promise<string> {
  const folder = await mkdtemp(join(parent, "agent-"));
  const tooLong = AbortSignal.timeout(minutes * 60_000);
  try {
    return await runners[ask.model.vendor](ask, { folder, signal: AbortSignal.any([signal, tooLong]) });
  } catch (error) {
    if (!tooLong.aborted) throw error;
    const time = minutes === 1 ? "a minute" : `${minutes} minutes`;
    throw new AgentError("slow", `${TOOL_NAMES[ask.model.vendor]} took longer than ${time}, so it was stopped.`, { cause: error });
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

function asAgentError(error: unknown, vendor: Vendor): AgentError {
  if (error instanceof AgentError) return error;
  if (error instanceof CommandTooLong) return new AgentError("broken", error.message, { cause: error });
  if (error instanceof Error && "code" in error && error.code === "ENOENT") {
    return new AgentError("signIn", `${TOOL_NAMES[vendor]} isn't installed on the worker's Mac.`, { cause: error });
  }
  return new AgentError("broken", `${TOOL_NAMES[vendor]} stopped before it finished.`, { cause: error });
}
