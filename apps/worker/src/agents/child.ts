import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Only what a tool needs to find itself, its sign-in and its files. A metered API key never gets through. */
const PASSED_ON = ["HOME", "CLAUDE_CONFIG_DIR", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM"];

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
 * Starts a tool in its own process group, so stopping it stops whatever it started too. Hold it with
 * `await using`: however a run ends, the tool is gone before anything else happens.
 */
export function startChild({ command, args, folder, env = {}, signal }: Start): Child {
  signal.throwIfAborted();
  const kept = Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  const child = spawn(command, args, { cwd: folder, env: { ...kept, ...env }, stdio: ["pipe", "pipe", "pipe"], detached: true });
  const kill = (how: NodeJS.Signals): void => {
    try {
      if (child.pid) process.kill(-child.pid, how);
    } catch {
      // The whole group has already gone.
    }
  };
  let last: NodeJS.Timeout | undefined;
  let isGone = false;
  const stop = (): void => {
    if (isGone) return;
    kill("SIGTERM");
    last ??= setTimeout(() => kill("SIGKILL"), 2_000);
  };
  signal.addEventListener("abort", stop, { once: true });

  let said = "";
  const hear = (text: string): void => {
    said = (said + text).slice(-8_000);
  };
  child.stderr.on("data", (chunk: Buffer) => hear(chunk.toString()));
  // A tool that stops early closes its input. Its exit code says why.
  child.stdin.on("error", () => undefined);
  const closed = new Promise<{ code: number | null; said: string }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, said }));
  }).finally(() => {
    isGone = true;
    clearTimeout(last);
    signal.removeEventListener("abort", stop);
  });
  closed.catch(() => undefined);
  return {
    lines: jsonLines(createInterface({ input: child.stdout }), hear),
    write: (value) => void child.stdin.write(`${JSON.stringify(value)}\n`),
    endInput: () => void child.stdin.end(),
    closed,
    async [Symbol.asyncDispose]() {
      stop();
      await closed.catch(() => undefined);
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
