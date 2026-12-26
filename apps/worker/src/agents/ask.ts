import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { detail, log } from "../log.ts";
import { providerIn } from "../providers/legacy.ts";
import { type Call, MeterRefused } from "../providers/meter.ts";
import { adapterFor, isMetered, toolName } from "../providers/registry.ts";
import { findJson, parsePartial } from "./partial.ts";
import { whoAnswers } from "./models.ts";
import { note } from "./standing.ts";
import { asAgentError } from "./trouble.ts";
import { AgentError, type Ask, CantSee } from "./types.ts";

export type Limits = {
  /** A folder that goes away with the job. Each run gets an empty one inside it. */
  folder: string;
  signal: AbortSignal;
  minutes: number;
  /** Whether a run that broke may start over. By default it may, once. Whoever is paid by use is never asked twice. */
  mayRetry?: () => boolean;
  /** Which call of its job this is. Whoever is paid by use is never asked without it. */
  call?: Call;
};

/** Asks an agent and waits for plain words. */
export async function askWords(ask: Omit<Ask, "schema">, limits: Limits): Promise<string> {
  return attempt(ask, limits, (text) => {
    if (!text.trim()) throw new AgentError("broken", `${toolName(providerIn(ask.model))} finished without saying anything.`);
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
    if (wrong !== undefined || !read.success) throw new WrongAnswer(toolName(providerIn(ask.model)), wrong ?? "");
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

async function attempt<T>(asked: Ask, limits: Limits, read: (text: string) => T): Promise<T> {
  const ask = { ...asked, model: await whoAnswers(asked.model, limits.signal) };
  const provider = providerIn(ask.model);
  const about = { model: ask.model.model, effort: ask.model.effort };
  // A second question costs as much as the first, and nobody allowed that one.
  const most = isMetered(provider) ? 1 : 2;
  for (let tries = 1, prompt = ask.prompt; ; tries++) {
    const started = performance.now();
    try {
      const answer = read(await runOnce({ ...ask, prompt }, limits));
      note(provider);
      log("an agent answered", { ...about, ms: Math.round(performance.now() - started) });
      return answer;
    } catch (error) {
      limits.signal.throwIfAborted();
      log("an agent failed", { ...about, tries, ms: Math.round(performance.now() - started), error: detail(error) });
      const failure = asAgentError(error, provider);
      // It would say the same again, and it still answers what comes without a picture.
      if (failure instanceof CantSee) throw failure;
      // An answer ALM can't use is still an answer. A no to one call says nothing about the next.
      if (!(failure instanceof MeterRefused) || failure.isAboutCap) note(provider, failure instanceof WrongAnswer ? undefined : failure);
      if (failure.trouble !== "broken" || tries >= most || limits.mayRetry?.() === false) throw failure;
      if (failure instanceof WrongAnswer) prompt = `${ask.prompt}\n\nYour last answer could not be used: ${failure.why}\nAnswer again, in full.`;
    }
  }
}

async function runOnce(ask: Ask, { folder: parent, signal, minutes, call }: Limits): Promise<string> {
  const folder = await mkdtemp(join(parent, "agent-"));
  const tooLong = AbortSignal.timeout(minutes * 60_000);
  try {
    const { models } = await adapterFor(providerIn(ask.model));
    if (!models) throw new AgentError("broken", `${toolName(providerIn(ask.model))} can't write.`);
    return await models.run(ask, { folder, signal: AbortSignal.any([signal, tooLong]), ...(call && { call }) });
  } catch (error) {
    if (!tooLong.aborted) throw error;
    const time = minutes === 1 ? "a minute" : `${minutes} minutes`;
    throw new AgentError("slow", `${toolName(providerIn(ask.model))} took longer than ${time}, so it was stopped.`, { cause: error });
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
