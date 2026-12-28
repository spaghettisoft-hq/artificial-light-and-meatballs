import { constants, homedir, setPriority } from "node:os";
import { resolve } from "node:path";
import { finished } from "node:stream/promises";
import { appPaths } from "./paths.ts";
import { findOnPath, killTree, programName, spawnSafe } from "./process.ts";
import { ownCatalog } from "./tools/catalog.ts";
import { findInstalledNow } from "./tools/install.ts";

export type RunOptions = {
  signal?: AbortSignal | undefined;
  /** Writes to the tool's input, then this closes it. */
  feed?: (write: (chunk: Uint8Array) => Promise<void>) => Promise<void>;
  /** Gets the tool's output as it comes, instead of all of it at the end. */
  take?: (chunk: Buffer) => void;
  /** Hears what the tool says beside its output. */
  hear?: (text: string) => void;
  /** Stops everything the tool started along with it, for one that is only a wrapper around another. */
  group?: boolean;
  /** All the tool gets to see of the environment. Without it, that is everything ALM has. */
  env?: Record<string, string>;
  /** The folder the tool runs in. */
  cwd?: string;
};

/** A tool that stopped with an error. `message` holds its last words. */
export class ToolError extends Error {
  override name = "ToolError";
}

/** A file that this computer's tools can't open. `message` is a plain sentence that says what to add instead. */
export class CantRead extends ToolError {
  override name = "CantRead";
}

/** `ALM_FFMPEG_DIR`: the folder with FFmpeg and ffprobe. Without it they come from the build ALM installed, and then from the `PATH`. */
export function tool(name: "ffmpeg" | "ffprobe"): string {
  const { env, platform } = process;
  const { ffmpeg: chosen, tools } = appPaths({ env, platform, home: homedir() });
  const folder = chosen ?? (ffmpegBuild && findInstalledNow(ffmpegBuild, tools));
  // Whole, because a tool may run in another folder.
  return folder ? resolve(folder, programName(name)) : (findOnPath(name) ?? name);
}

/** The catalog's FFmpeg for this system, if it has one. */
const ffmpegBuild = ownCatalog().find(({ id }) => id === "ffmpeg");

/** Runs FFmpeg and returns what it wrote to standard output. */
export function ffmpeg(args: readonly string[], options?: RunOptions): Promise<Buffer> {
  return run(tool("ffmpeg"), ["-nostdin", "-loglevel", "error", "-y", ...args], options);
}

export async function ffprobe(args: readonly string[], options?: RunOptions): Promise<unknown> {
  const out = await run(tool("ffprobe"), ["-v", "error", "-of", "json", ...args], options);
  return JSON.parse(out.toString("utf8"));
}

/** What FFmpeg reports about a file when a filter measures it. */
export async function ffmpegReport(args: readonly string[], options?: RunOptions): Promise<string> {
  let report = "";
  await run(tool("ffmpeg"), ["-nostdin", "-hide_banner", "-nostats", ...args], { ...options, hear: (text) => (report += text) });
  return report;
}

/** Runs a tool to its end. However that goes, the tool is gone before this settles. */
export async function run(
  command: string,
  args: readonly string[],
  { signal, feed, take, hear, group = false, env, cwd }: RunOptions = {},
): Promise<Buffer> {
  signal?.throwIfAborted();
  const child = spawnSafe({ command, args, group, ...(env && { env }), ...(cwd && { cwd }), stdio: [feed ? "pipe" : "ignore", "pipe", "pipe"] });
  if (child.pid) yieldToSpeech(child.pid);
  let killing: Promise<void> | undefined;
  let isClosed = false;
  const stop = (): void => {
    if (!isClosed) killing ??= killTree(child, { graceMs: 0 });
  };
  signal?.addEventListener("abort", stop, { once: true });
  const out: Buffer[] = [];
  let said = "";
  child.stdout?.on("data", take ?? ((chunk: Buffer) => out.push(chunk)));
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    said = (said + text).slice(-20_000);
    hear?.(text);
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      isClosed = true;
      resolve(code);
    });
  });
  try {
    const [code] = await Promise.all([closed, feed && child.stdin ? feedInput(child.stdin, feed, signal) : undefined]);
    signal?.throwIfAborted();
    if (code === 0) return Buffer.concat(out);
    const last = said.trim().split("\n").slice(-4).join("\n");
    throw new ToolError(`${command.split(/[\\/]/).at(-1)} stopped with ${code ?? "a signal"}: ${last}`);
  } finally {
    signal?.removeEventListener("abort", stop);
    stop();
    await Promise.all([killing, closed.catch(() => undefined)]);
  }
}

/** A render can wait a little. Someone waiting to hear a line can't. */
export function yieldToSpeech(pid: number): void {
  try {
    setPriority(pid, constants.priority.PRIORITY_LOW);
  } catch {
    // It was so quick that it has already finished.
  }
}

async function feedInput(
  input: NodeJS.WritableStream,
  feed: NonNullable<RunOptions["feed"]>,
  signal: AbortSignal | undefined,
): Promise<void> {
  let broken = false;
  // A tool that stops early closes its input. Its exit code says why, so that is what we report.
  input.on("error", () => (broken = true));
  await feed(async (chunk) => {
    if (broken || signal?.aborted) return;
    if (!input.write(chunk)) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          input.off("drain", done);
          input.off("close", done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        input.once("drain", done);
        input.once("close", done);
        signal?.addEventListener("abort", done, { once: true });
      });
    }
  });
  input.end();
  await finished(input).catch(() => undefined);
}
