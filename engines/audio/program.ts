import type { ChildProcess } from "node:child_process";
import { dirname, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import * as z from "zod/mini";
import { killTree, passedOn, spawnSafe } from "../process.ts";
import { shipped } from "../shipped.ts";
import { tool } from "../tool.ts";
import type { AudioTask } from "./manifest.ts";
import type { Pack } from "./packs.ts";

/** What ALM asks a model's program, a line of JSON each. `runners/alm_protocol.py` has the whole of it, from the other side. */
type Ask = { op: "probe" } | { op: "load"; model: string } | { op: "run"; does: AudioTask; request: object; out: string } | { op: "cancel"; of: number } | { op: "unload" };

const answer = z.union([
  z.object({ id: z.number(), ok: z.literal(true), result: z.record(z.string(), z.unknown()) }),
  z.object({ id: z.number(), ok: z.literal(false), code: z._default(z.string(), "failed"), error: z._default(z.string(), "It didn't say why.") }),
  z.object({ id: z.number(), progress: z.number(), message: z.optional(z.string()) }),
]);
type Answer = z.infer<typeof answer>;
const probed = z.object({ protocol: z.literal(1) });
const made = z.object({ path: z.string(), seed: z.optional(z.number()) });
/** A file that a model made, in the job's own folder. */
export type Made = z.infer<typeof made>;

/** A model's program said no, or it is gone. `message` is a plain sentence. */
export class ProgramFailed extends Error {
  override name = "ProgramFailed";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export type Start = { command: string; args: readonly string[]; home?: string | undefined };
export type RunHold = { signal?: AbortSignal | undefined; progress?: ((fraction: number, message?: string) => void) | undefined };
type Waiting = { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void; progress: RunHold["progress"] };

/** What starts for a model: the director's own program, or ALM's small one in their Python. */
export function startOf(pack: Pack, script: string): Start {
  if ("command" in pack) return { command: pack.command[0], args: pack.command.slice(1) };
  // -u, so that an answer is out when it is written.
  return { command: pack.python, args: ["-u", fileURLToPath(shipped(`runners/${script}`, new URL(`./runners/${script}`, import.meta.url)))], home: pack.home };
}

/** Which cards there are, and where their drivers lie. Everything else that `passedOn` leaves out stays out, and so do all keys. */
const CARDS = ["CUDA_VISIBLE_DEVICES", "CUDA_HOME", "CUDA_PATH", "LD_LIBRARY_PATH"];
/** Whatever a library would like to fetch, it doesn't. ALM downloads only what the director asked for, and never installs a package. */
const STAYS_HERE = {
  HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", HF_DATASETS_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1", PIP_NO_INDEX: "1", UV_OFFLINE: "1",
  PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1",
};

function envFor({ home }: Start): Record<string, string> {
  const env: Record<string, string> = { ...passedOn(), ...STAYS_HERE, ...(home && { ALM_PACK_HOME: home }) };
  for (const name of CARDS) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  // Some models call FFmpeg by its name.
  const ffmpeg = dirname(tool("ffmpeg"));
  if (ffmpeg !== ".") env.PATH = [ffmpeg, env.PATH].filter(Boolean).join(process.platform === "win32" ? ";" : ":");
  return env;
}

/** How long a program may take to say a word, such as while it reads 20 GB of weights. After that it hangs. */
const SILENT_MS = 20 * 60_000;
/** How long one has to hear that it was cancelled, before it is ended. Nobody waits for that. */
const GRACE_MS = 300;

/**
 * A model in a program of its own. It crashes, runs out of memory and gets stopped without anybody else noticing. Once it is gone it
 * stays gone, and whoever needs it starts another.
 */
export class Program {
  private readonly child: ChildProcess;
  private readonly name: string;
  private readonly waiting = new Map<number, Waiting>();
  private next = 1;
  private gone: Error | undefined;
  private said = "";
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private readonly closed: Promise<void>;

  /** `name` is for a sentence. With `group` it leads one, so that everything it starts ends with it. In a process that leads one already it needs none. */
  constructor(name: string, start: Start, { group = true }: { group?: boolean } = {}) {
    this.name = name;
    this.child = spawnSafe({ command: start.command, args: start.args, group, env: envFor(start), stdio: ["pipe", "pipe", "pipe"] });
    const { child } = this;
    // Its exit says why.
    child.stdin?.on("error", () => undefined);
    // Only its last words are kept. What it prints can have the director's own in it, and those are for no log.
    child.stderr?.on("data", (chunk: Buffer) => (this.said = (this.said + chunk.toString("utf8")).slice(-4_000)));
    if (child.stdout) createInterface({ input: child.stdout }).on("line", (line) => this.hear(line));
    this.closed = new Promise((done) => {
      child.once("error", () => {
        this.end(new ProgramFailed("gone", `${name} can't start. Look at where its pack says it is.`));
        done();
      });
      child.once("close", (code, signal) => {
        this.end(this.whyItStopped(code, signal));
        // After a crash of its own, what it started may still be there.
        if (group) void killTree(child, { graceMs: 0 });
        done();
      });
    });
  }

  get isGone(): boolean {
    return this.gone !== undefined;
  }

  /** Whether it speaks this protocol. Nothing is loaded yet. */
  async probe(hold?: RunHold): Promise<void> {
    const result = await this.ask({ op: "probe" }, hold);
    if (!probed.safeParse(result).success) throw new ProgramFailed("protocol", `${this.name} speaks another protocol than ALM. Update its pack.`);
  }

  /** Reads the model in this folder. */
  async load(model: string, hold?: RunHold): Promise<void> {
    await this.ask({ op: "load", model }, hold);
  }

  /** Makes one thing. `out` is where it goes, in a folder that is the job's own. */
  async run(task: { does: AudioTask; request: object; out: string }, hold?: RunHold): Promise<Made> {
    const result = made.safeParse(await this.ask({ op: "run", ...task }, hold));
    const folder = resolve(dirname(task.out)) + sep;
    // It may have another ending than was asked for. It is never a file from somewhere else.
    if (!result.success || !resolve(result.data.path).startsWith(folder)) throw new ProgramFailed("protocol", `${this.name} didn't say where it put what it made.`);
    return result.data;
  }

  /** Lets go of the model and keeps the program. */
  async unload(hold?: RunHold): Promise<void> {
    await this.ask({ op: "unload" }, hold);
  }

  /** Ends it with everything it started. */
  async close(): Promise<void> {
    this.end(new ProgramFailed("gone", `${this.name} was stopped.`));
    await killTree(this.child, { graceMs: 0 });
    await this.closed;
  }

  private async ask(question: Ask, { signal, progress }: RunHold = {}): Promise<Record<string, unknown>> {
    signal?.throwIfAborted();
    if (this.gone) throw this.gone;
    const id = this.next++;
    const answered = new Promise<Record<string, unknown>>((resolve, reject) => this.waiting.set(id, { resolve, reject, progress }));
    this.watch();
    this.tell(id, question);
    const cancelled = Promise.withResolvers<never>();
    const cancel = (): void => {
      // Whoever cancelled hears their own reason, and not that a program is gone.
      cancelled.reject(signal?.reason);
      // It may be in the middle of a sum that nothing gets through to. So it is told, and then it ends either way.
      this.tell(this.next++, { op: "cancel", of: id });
      this.end(new ProgramFailed("gone", `${this.name} was stopped.`));
      setTimeout(() => void killTree(this.child, { graceMs: 0 }), GRACE_MS);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await Promise.race([answered, cancelled.promise]);
    } finally {
      signal?.removeEventListener("abort", cancel);
      answered.catch(() => undefined);
    }
  }

  private tell(id: number, question: Ask): void {
    this.child.stdin?.write(`${JSON.stringify({ id, ...question })}\n`);
  }

  private hear(line: string): void {
    // A line that a library printed there is nobody's answer.
    if (!line.startsWith("{")) return;
    const read = readAnswer(line);
    if (!read) {
      // Nobody knows whose answer this was, and waiting for another could take forever.
      this.end(new ProgramFailed("protocol", `${this.name} gave an answer that ALM can't read.`));
      void killTree(this.child, { graceMs: 0 });
      return;
    }
    const waiting = this.waiting.get(read.id);
    if (!waiting) return;
    if ("progress" in read) {
      this.watch();
      waiting.progress?.(Math.min(1, Math.max(0, read.progress)), read.message);
      return;
    }
    this.waiting.delete(read.id);
    this.watch();
    if (read.ok) waiting.resolve(read.result);
    else waiting.reject(new ProgramFailed(read.code, read.code === "outOfMemory" ? `${this.name} ran out of memory. Close other programs, make it shorter, or choose a smaller model.` : `${this.name}: ${read.error}`));
  }

  /** Ends one that has gone silent while somebody waits. */
  private watch(): void {
    clearTimeout(this.watchdog);
    if (this.waiting.size === 0 || this.gone) return;
    this.watchdog = setTimeout(() => {
      this.end(new ProgramFailed("hangs", `${this.name} stopped answering, so ALM ended it. Try it again.`));
      void killTree(this.child, { graceMs: 0 });
    }, SILENT_MS);
    this.watchdog.unref();
  }

  private end(why: Error): void {
    this.gone ??= why;
    clearTimeout(this.watchdog);
    for (const { reject } of this.waiting.values()) reject(this.gone);
    this.waiting.clear();
  }

  private whyItStopped(code: number | null, signal: NodeJS.Signals | null): ProgramFailed {
    // The system ends whatever takes the last of the memory, and doesn't say so.
    if (signal === "SIGKILL" || code === 137) return new ProgramFailed("outOfMemory", `${this.name} was ended by the system, which mostly means that the memory ran out. Close other programs, or choose a smaller model.`);
    const last = this.said.trim().split("\n").at(-1)?.trim().slice(0, 200);
    return new ProgramFailed("crashed", `${this.name} stopped by itself${last ? `: ${last}` : "."}`);
  }
}

function readAnswer(line: string): Answer | undefined {
  try {
    return answer.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}
