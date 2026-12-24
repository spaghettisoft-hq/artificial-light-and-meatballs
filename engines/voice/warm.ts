import { type ChildProcess, fork } from "node:child_process";
import { fileURLToPath } from "node:url";

/** What every such process says about itself. Anything else it sends has an `id` and is an answer. */
export type AboutItself = { type: "ready" } | { type: "broken"; message: string };

type Waiting<Reply> = { resolve: (reply: Reply) => void; reject: (error: Error) => void };

/**
 * A model that stays loaded in a process of its own, so a crash in it can't take the worker down. If
 * the process dies, the next question starts a new one.
 */
export class WarmModel<Request extends object, Reply extends { id: number }> {
  private child: ChildProcess | undefined;
  private ready: Promise<void> | undefined;
  /** What this child was told to load. */
  private loaded = "";
  /** Questions that this child still owes an answer. */
  private waiting = new Map<number, Waiting<Reply>>();
  private next = 1;
  private readonly program: URL;
  private readonly name: string;

  constructor(program: URL, name: string) {
    this.program = program;
    this.name = name;
  }

  /** Loads the model ahead of the first question. The process gets `plan` as JSON, and another plan starts another process. */
  warm(plan: object = {}): Promise<void> {
    const wanted = JSON.stringify(plan);
    if (this.child && this.ready && this.loaded === wanted) return this.ready;
    this.child?.kill("SIGKILL");
    this.loaded = wanted;
    const child = fork(fileURLToPath(this.program), [wanted], { serialization: "advanced", execArgv: [], windowsHide: true });
    const waiting = new Map<number, Waiting<Reply>>();
    this.child = child;
    this.waiting = waiting;
    this.ready = new Promise<void>((resolve, reject) => {
      let reason = `The ${this.name} process stopped.`;
      child.on("message", (message: AboutItself | Reply) => {
        if ("id" in message) {
          waiting.get(message.id)?.resolve(message);
          waiting.delete(message.id);
        } else if (message.type === "ready") resolve();
        else reason = message.message;
      });
      child.once("error", (error) => (reason = error.message));
      child.once("close", () => {
        if (this.child === child) this.child = undefined;
        reject(new Error(reason));
        for (const { reject: fail } of waiting.values()) fail(new Error(reason));
        waiting.clear();
      });
    });
    // Whoever asks next hears about a failed start. Warming ahead must not crash the worker.
    this.ready.catch(() => undefined);
    return this.ready;
  }

  async ask(question: Request, signal?: AbortSignal, plan?: object): Promise<Reply> {
    await this.orCancelled(this.warm(plan), signal);
    return this.orCancelled(this.send(question), signal);
  }

  async close(): Promise<void> {
    const { child } = this;
    if (!child) return;
    const gone = new Promise((resolve) => child.once("close", resolve));
    child.kill("SIGKILL");
    await gone;
  }

  /**
   * Lets go of a cancelled question at once. The child may be hanging on it, so it goes too, and the
   * next question starts a new one.
   */
  private async orCancelled<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return work;
    const cancelled = Promise.withResolvers<never>();
    const cancel = (): void => {
      this.child?.kill("SIGKILL");
      this.child = undefined;
      cancelled.reject(signal.reason);
    };
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await Promise.race([work, cancelled.promise]);
    } finally {
      signal.removeEventListener("abort", cancel);
      work.catch(() => undefined);
    }
  }

  private send(question: Request): Promise<Reply> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child?.send({ id, ...question }, (error) => {
        if (error) reject(error);
      });
    });
  }
}
