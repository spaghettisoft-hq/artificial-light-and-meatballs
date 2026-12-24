import { type Child, startChild } from "./child.ts";
import { bareClaude, checkTools, event } from "./claude.ts";
import { troubleFrom } from "./trouble.ts";
import { AgentError, type Model } from "./types.ts";

/** Longer than any answer about one sentence. */
const PATIENCE_MS = 20_000;

/** What a question can bring along, and who listens while it is answered. */
export type Asking = {
  images?: readonly { mimeType: string; data: string }[];
  /** Everything it said so far, one text before, between and after its tools. */
  onText?: (blocks: readonly string[]) => void;
  /** It starts on this one now. */
  onBegin?: () => void;
  patienceMs?: number;
};
type Turn = { about: string; prompt: string; done: (text: string) => void; fail: (error: unknown) => void; timer?: NodeJS.Timeout; blocks: string[] } & Asking;

/** Somebody asked again about the same thing, so nobody waits for this answer. */
export class Overtaken extends Error {
  override name = "Overtaken";
}

/**
 * One Claude that stays open and is asked again and again. Starting it is most of the wait for a short
 * answer. It remembers what was said before. Without `servers` it has no tools, so all it can do is answer.
 */
export class OpenClaude {
  private readonly child: Child;
  private readonly stop = new AbortController();
  /** In the order they were asked. The first is being answered. */
  private turns: Turn[] = [];
  private isGone = false;
  /** How many answers it gave. They all stay in its memory, which makes it slower. */
  answers = 0;

  constructor(model: Model, role: string, folder: string, servers: object = {}) {
    this.child = startChild({ command: "claude", args: bareClaude(model, role, servers), folder, signal: this.stop.signal });
    void this.listen();
  }

  get isOpen(): boolean {
    return !this.isGone;
  }

  /** Nobody waits for an answer. */
  get isIdle(): boolean {
    return this.turns.length === 0;
  }

  /** An older question about the same thing is dropped, also in the middle of its answer. So is one whose `signal` aborts. */
  async ask(about: string, prompt: string, signal?: AbortSignal, more: Asking = {}): Promise<string> {
    signal?.throwIfAborted();
    if (this.isGone) throw new AgentError("broken", "Claude stopped before it finished.");
    const { promise, resolve: done, reject: fail } = Promise.withResolvers<string>();
    const old = this.turns.findLast((turn) => turn.about === about);
    const turn: Turn = { ...more, about, prompt, done, fail, blocks: [] };
    this.turns.push(turn);
    if (old) this.drop(old, new Overtaken("They went on."));
    if (this.turns[0] === turn) this.begin();
    const stop = () => this.drop(turn, signal?.reason);
    signal?.addEventListener("abort", stop, { once: true });
    return promise.finally(() => signal?.removeEventListener("abort", stop));
  }

  /** Nobody waits for this answer any more. */
  private drop(turn: Turn, why: unknown): void {
    if (!this.turns.includes(turn)) return;
    turn.fail(why);
    // The one it is answering ends by itself in a moment, and then the next begins.
    if (turn === this.turns[0]) this.child.write({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } });
    else this.turns = this.turns.filter((each) => each !== turn);
  }

  async close(): Promise<void> {
    this.isGone = true;
    this.stop.abort();
    await this.child[Symbol.asyncDispose]();
  }

  private begin(): void {
    const [turn] = this.turns;
    if (!turn) return;
    turn.timer = setTimeout(() => this.end(new AgentError("slow", "Claude took too long to answer.")), turn.patienceMs ?? PATIENCE_MS);
    turn.onBegin?.();
    const pictures = (turn.images ?? []).map(({ mimeType, data }) => ({ type: "image", source: { type: "base64", media_type: mimeType, data } }));
    this.child.write({ type: "user", message: { role: "user", content: [...pictures, { type: "text", text: turn.prompt }] } });
  }

  private async listen(): Promise<void> {
    let resetsAt: Date | undefined;
    try {
      for await (const line of this.child.lines) {
        const read = event.safeParse(line);
        if (!read.success) continue;
        const said = read.data;
        if (said.type === "system" && said.subtype === "init") checkTools([...(said.tools ?? []), ...(said.mcp_servers ?? []).map(({ name }) => `mcp__${name}__`)]);
        else if (said.type === "rate_limit_event" && said.rate_limit_info.status === "rejected") resetsAt = said.rate_limit_info.resetsAt ? new Date(said.rate_limit_info.resetsAt * 1000) : undefined;
        else if (said.type === "stream_event") {
          const { type, content_block: block, delta } = said.event;
          const turn = this.turns[0];
          if (!turn?.onText) continue;
          if (type === "content_block_start" && block?.type === "text") turn.blocks.push("");
          else if (delta?.text) {
            turn.blocks[turn.blocks.length - 1] += delta.text;
            turn.onText(turn.blocks);
          }
        } else if (said.type === "result") {
          const turn = this.turns.shift();
          clearTimeout(turn?.timer);
          this.answers += 1;
          // For one that was overtaken this does nothing. It has failed already.
          if (said.is_error || said.subtype !== "success") turn?.fail(troubleFrom("anthropic", said.result ?? said.subtype, resetsAt));
          else turn?.done(said.result ?? "");
          this.begin();
        }
      }
      this.end(troubleFrom("anthropic", (await this.child.closed).said, resetsAt));
    } catch (error) {
      this.end(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** It is of no use any more, and everybody who waits hears why. */
  private end(why: Error): void {
    this.isGone = true;
    this.stop.abort();
    for (const { fail, timer } of this.turns.splice(0)) {
      clearTimeout(timer);
      fail(why);
    }
  }
}
