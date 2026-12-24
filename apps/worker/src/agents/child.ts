import { createInterface } from "node:readline";
import { killTree, passedOn, spawnSafe } from "../../../../engines/process.ts";

export type Child = {
  /** Every line of output that is JSON. */
  lines: AsyncIterable<unknown>;
  write: (value: object) => void;
  endInput: () => void;
  /** Its exit code and its last words, once it is gone. */
  closed: Promise<{ code: number | null; said: string }>;
} & AsyncDisposable;

type Start = { command: string; args: readonly string[]; folder: string; env?: Record<string, string>; signal: AbortSignal };

/**
 * Starts a tool so that stopping it stops whatever it started too. Hold it with `await using`: however
 * a run ends, the tool is gone before anything else happens. A metered API key never gets through.
 */
export function startChild({ command, args, folder, env = {}, signal }: Start): Child {
  signal.throwIfAborted();
  const child = spawnSafe({ command, args, group: true, cwd: folder, env: { ...passedOn(), ...env }, stdio: ["pipe", "pipe", "pipe"] });
  let killing: Promise<void> | undefined;
  let isGone = false;
  const stop = (): void => {
    if (!isGone) killing ??= killTree(child);
  };
  signal.addEventListener("abort", stop, { once: true });

  let said = "";
  const hear = (text: string): void => {
    said = (said + text).slice(-8_000);
  };
  child.stderr.on("data", (chunk: Buffer) => hear(chunk.toString()));
  // A tool that stops early closes its input. Its exit code says why.
  child.stdin.on("error", () => undefined);
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise<{ code: number | null; said: string }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, said }));
  }).finally(() => {
    isGone = true;
    // It doesn't notice by itself when the output was cut off.
    lines.close();
    signal.removeEventListener("abort", stop);
  });
  closed.catch(() => undefined);
  return {
    lines: jsonLines(lines, hear),
    write: (value) => void child.stdin.write(`${JSON.stringify(value)}\n`),
    endInput: () => void child.stdin.end(),
    closed,
    async [Symbol.asyncDispose]() {
      stop();
      await Promise.all([killing, closed.catch(() => undefined)]);
    },
  };
}

async function* jsonLines(lines: AsyncIterable<string>, hear: (text: string) => void): AsyncGenerator<unknown> {
  for await (const line of lines) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      hear(`${line}\n`);
      continue;
    }
    yield value;
  }
}
