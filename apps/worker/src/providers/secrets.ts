/** Where an adapter gets its API key. It asks each time, because the director may have entered another one since. */
export type SecretProvider = {
  /** The key in this slot of `providers/registry.json`, or nothing when the director entered none. */
  get: (slot: string, signal?: AbortSignal) => Promise<string | undefined>;
};

/** What the worker asks the app that started it, on its output. */
export type SecretQuestion = { type: "secret"; id: string; slot: string };

/** The system may ask the director to unlock the keychain first. */
const PATIENCE_MS = 120_000;

/**
 * Keys over the same JSON lines that start and stop the worker. A key never comes over HTTP, is in no command line
 * and no environment, and is written nowhere. So no other program sees one, also none that the worker starts.
 */
export class SecretPipe implements SecretProvider {
  readonly ask: (question: SecretQuestion) => void;
  readonly patienceMs: number;
  readonly waiting = new Map<string, (key: string | undefined, problem?: Error) => void>();
  asked = 0;
  isClosed = false;

  constructor(ask: (question: SecretQuestion) => void, patienceMs = PATIENCE_MS) {
    this.ask = ask;
    this.patienceMs = patienceMs;
  }

  /** Whatever goes wrong, also at once, is a promise that fails. It never throws. */
  get(slot: string, signal?: AbortSignal): Promise<string | undefined> {
    const dropped = (): Error => (signal?.reason instanceof Error ? signal.reason : new Error("Nobody waits for that API key any more."));
    if (signal?.aborted) return Promise.reject(dropped());
    if (this.isClosed) return Promise.reject(new Error("ALM is gone, and the API keys with it."));
    const id = String(++this.asked);
    return new Promise((resolve, reject) => {
      const end = (key: string | undefined, problem?: Error): void => {
        if (!this.waiting.delete(id)) return;
        clearTimeout(limit);
        signal?.removeEventListener("abort", stop);
        if (problem) reject(problem);
        else resolve(key);
      };
      const stop = (): void => end(undefined, dropped());
      const limit = setTimeout(() => end(undefined, new Error(`ALM didn't hand over the API key for ${slot} in time.`)), this.patienceMs);
      signal?.addEventListener("abort", stop, { once: true });
      this.waiting.set(id, end);
      try {
        this.ask({ type: "secret", id, slot });
      } catch (problem) {
        end(undefined, problem instanceof Error ? problem : new Error(`ALM couldn't be asked for the API key for ${slot}.`));
      }
    });
  }

  /** Takes what the app said. Whether it was an answer that anybody waits for. Nothing in it is ever logged. */
  hear(said: { id?: unknown; value?: unknown }): boolean {
    const end = typeof said.id === "string" ? this.waiting.get(said.id) : undefined;
    if (!end) return false;
    end(typeof said.value === "string" && said.value !== "" ? said.value : undefined);
    return true;
  }

  /** The app is gone. */
  close(): void {
    this.isClosed = true;
    for (const end of [...this.waiting.values()]) end(undefined, new Error("ALM is gone, and the API keys with it."));
  }
}

/** A worker that nobody supervises has no keys, whatever is in its environment. */
const NONE: SecretProvider = { get: async () => undefined };
let source = NONE;

/** The one place adapters get their key from. */
export const secrets: SecretProvider = { get: (slot, signal) => source.get(slot, signal) };

/** Says where keys come from: the pipe to the app, or in a test made-up ones. Call what it returns to take that back. */
export function useSecrets(from: SecretProvider): () => void {
  source = from;
  return () => {
    if (source === from) source = NONE;
  };
}
