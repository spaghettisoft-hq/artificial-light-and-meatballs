import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { adapterFor, toolName } from "../providers/registry.ts";
import { providerIn } from "../providers/legacy.ts";
import type { ModelRunner, Session, SessionStart } from "../providers/types.ts";
import { whoAnswers } from "./models.ts";
import { page, part } from "./prompts.ts";
import { note } from "./standing.ts";
import { asAgentError } from "./trouble.ts";
import { AgentError, type Asking, CantSee, type Model, Overtaken } from "./types.ts";

/**
 * Somebody who is asked again and again and remembers what was said. Where the provider can't stay open, each
 * question is a run of its own that is told the last of the conversation. That is slower and works the same.
 */
export async function openSession(wanted: Model, start: Omit<SessionStart, "model">): Promise<Session> {
  const model = await whoAnswers(wanted, AbortSignal.timeout(PATIENCE_MS));
  const provider = providerIn(model);
  const { models } = await adapterFor(provider);
  if (!models) throw new AgentError("broken", `${toolName(provider)} can't write.`);
  if (start.tools && !models.accepts.includes("tools")) throw new AgentError("broken", `${toolName(provider)} can't use ALM's tools.`);
  return models.openSession?.({ ...start, model }) ?? new TurnByTurn(provider, models, { ...start, model });
}

/** Starting the tool is part of every answer here. */
const PATIENCE_MS = 60_000;
/** How much of the conversation each run hears. */
const REMEMBERED = 12;
/** The pictures that may name their own file. Anything else is called a jpeg, so nothing from outside ends up in a path. */
const PICTURE = /^image\/(jpeg|png|webp|gif)$/;

/** A conversation with somebody who forgets everything after each answer. */
export class TurnByTurn implements Session {
  private readonly provider: string;
  private readonly models: ModelRunner;
  private readonly start: SessionStart;
  private readonly turns = new Set<{ about: string; stop: AbortController }>();
  private readonly said: { prompt: string; answer: string }[] = [];
  /** Each waits for the one before, because only one may use the tools at a time. */
  private last: Promise<unknown> = Promise.resolve();
  isOpen = true;
  answers = 0;

  constructor(provider: string, models: ModelRunner, start: SessionStart) {
    this.provider = provider;
    this.models = models;
    this.start = start;
  }

  get isIdle(): boolean {
    return this.turns.size === 0;
  }

  async ask(about: string, prompt: string, signal?: AbortSignal, more: Asking = {}): Promise<string> {
    signal?.throwIfAborted();
    if (!this.isOpen) throw this.closed();
    for (const old of this.turns) if (old.about === about) old.stop.abort(new Overtaken("They went on."));
    const turn = { about, stop: new AbortController() };
    this.turns.add(turn);
    const stopped = signal ? AbortSignal.any([signal, turn.stop.signal]) : turn.stop.signal;
    const answer = this.last.then(() => this.answer(prompt, stopped, more)).finally(() => this.turns.delete(turn));
    this.last = answer.catch(() => undefined);
    // Nobody waits for one that was dropped, also while it is still in line.
    const dropped = Promise.withResolvers<never>();
    const drop = (): void => dropped.reject(stopped.reason);
    stopped.addEventListener("abort", drop, { once: true });
    return Promise.race([answer, dropped.promise]).finally(() => stopped.removeEventListener("abort", drop));
  }

  async close(): Promise<void> {
    this.isOpen = false;
    for (const { stop } of this.turns) stop.abort(this.closed());
    await this.last;
  }

  private closed(): AgentError {
    return new AgentError("broken", `${toolName(this.provider)} stopped before it finished.`);
  }

  private async answer(prompt: string, stopped: AbortSignal, { images = [], onText, onBegin, patienceMs = PATIENCE_MS }: Asking): Promise<string> {
    stopped.throwIfAborted();
    const tooLong = AbortSignal.timeout(patienceMs);
    const folder = await mkdtemp(join(this.start.folder, "turn-"));
    try {
      const canSee = this.models.accepts.includes("images");
      const pictures = canSee ? await Promise.all(images.map(async ({ mimeType, data }, index) => {
        const path = join(folder, `picture-${index + 1}.${PICTURE.exec(mimeType)?.[1] ?? "jpeg"}`);
        await writeFile(path, data, "base64");
        return path;
      })) : [];
      const blocks: string[] = [];
      /** It says all of one text each time, and begins again after a tool. */
      const hear = (soFar: string): void => {
        const before = blocks.at(-1);
        if (before !== undefined && soFar.startsWith(before)) blocks[blocks.length - 1] = soFar;
        else blocks.push(soFar);
        if (!stopped.aborted) onText?.(blocks);
      };
      onBegin?.();
      const { model, role, tools } = this.start;
      const answer = await this.models.run({
        model, role, onText: hear, ...(tools && { tools }), ...(pictures.length > 0 && { images: pictures }),
        prompt: page(
          part("Earlier in this conversation", this.said.flatMap((one) => [`They said: ${one.prompt}`, `You said: ${one.answer}`])),
          !canSee && images.length > 0 ? "They put pictures with this that you can't see. Say so when it matters." : "",
          prompt,
        ),
      }, { folder, signal: AbortSignal.any([stopped, tooLong]) });
      // It may have finished all the same. Nobody heard this one, so it isn't part of the conversation.
      stopped.throwIfAborted();
      note(this.provider);
      // Some say it all at once.
      if (answer.trim() !== blocks.at(-1)?.trim()) hear(answer);
      this.said.push({ prompt, answer });
      if (this.said.length > REMEMBERED) this.said.shift();
      this.answers += 1;
      return answer;
    } catch (error) {
      stopped.throwIfAborted();
      const failure = tooLong.aborted ? new AgentError("slow", `${toolName(this.provider)} took too long to answer.`, { cause: error }) : asAgentError(error, this.provider);
      if (!(failure instanceof CantSee)) note(this.provider, failure);
      throw failure;
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
