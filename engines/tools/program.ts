import { spawn } from "node:child_process";
import { basename } from "node:path";
import { finished } from "node:stream/promises";

export type ProgramOptions = {
  signal?: AbortSignal | undefined;
  /** Added to ALM's own environment, for this program only. */
  env?: Readonly<Record<string, string>>;
  /** All that it reads from its input. */
  input?: string;
};

/** Runs a program of the system without a window, and returns what it wrote to its output. */
export async function runProgram(command: string, args: readonly string[], { signal, env, input }: ProgramOptions = {}): Promise<Buffer> {
  signal?.throwIfAborted();
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: "pipe", windowsHide: true });
  const stop = (): void => void child.kill("SIGKILL");
  signal?.addEventListener("abort", stop, { once: true });
  const out: Buffer[] = [];
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => (said = (said + chunk.toString("utf8")).slice(-20_000)));
  // One that stops early closes its input. Its exit code says why.
  finished(child.stdin).catch(() => undefined);
  child.stdin.end(input);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    signal?.throwIfAborted();
    if (code !== 0) throw new Error(`${basename(command)} stopped with ${code ?? "a signal"}: ${said.trim().split("\n").slice(-4).join("\n")}`);
    return Buffer.concat(out);
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
