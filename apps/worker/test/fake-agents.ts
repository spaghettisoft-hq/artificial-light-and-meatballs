import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type ToolName = "claude" | "codex" | "agy";
/** What a fake tool does with one request. The first one whose `when` is in the prompt is used. */
export type Scene = {
  tool?: ToolName;
  when?: string;
  /** Tool calls to make first. `$CHANGE` stands for the last change it made. */
  calls?: { name: string; args: Record<string, unknown> }[];
  /** An object is sent as JSON, in small pieces. */
  say?: unknown;
  /** Stops with this message instead. */
  fail?: string;
  /** Answers only after `release` with this name. */
  waitFor?: string;
  /** Never answers. */
  hang?: boolean;
  /** Claims to have more tools than it should. */
  extraTool?: string;
  /** What Codex says is left of the subscription, whatever it is asked. */
  left?: object;
  /** A picture its drawing tool makes, in base 64. */
  draw?: string;
  /** What Antigravity says is left of Gemini, from 0 to 1. */
  geminiLeft?: { window: "weekly" | "5h"; fraction?: number; resets?: string }[];
  /** What Antigravity's image tool is told instead of the words it was given. */
  tells?: string;
  /** How many of the pictures it takes along. */
  takes?: number;
  /** What Antigravity calls this run. */
  conversation?: string;
  /** The shape its image tool is told instead. */
  shape?: string;
  /** ChatGPT has room, and its drawing tool has none until then, in seconds. */
  drawsNoMore?: number;
  /** It writes down nothing about what it did. */
  forgets?: boolean;
  /** Nobody is signed in to this one. */
  signedOut?: ToolName;
  /** Only the first request gets this one. */
  once?: boolean;
};
export type Request = { tool: ToolName; args: string[]; prompt: string; role: string; keys: string[]; pictures: number; heard: string[]; pid: number; /** The files that Codex was shown, in their order. */ images?: string[]; /** What was in the files that Gemini draws from, in base 64. */ files?: string[] };

let isPretending = false;

/** Makes sure that a test which never thought of agents doesn't reach the real ones. */
export async function noRealAgents(folder: string): Promise<void> {
  if (!isPretending) await (await fakeAgents(folder)).play([{ fail: "This test has no agents." }]);
}

/** Puts pretend `claude`, `codex` and `agy` first on the PATH. They speak each tool's own language. */
export async function fakeAgents(folder: string) {
  isPretending = true;
  const bin = join(folder, "bin");
  await mkdir(bin, { recursive: true });
  const script = fileURLToPath(new URL("./fake-tool.mjs", import.meta.url));
  for (const tool of ["claude", "codex", "agy"]) {
    await writeFile(join(bin, tool), `#!/bin/sh\nexec "${process.execPath}" "${script}" ${tool} "${bin}" "$@"\n`);
    await chmod(join(bin, tool), 0o755);
  }
  process.env.PATH = `${bin}:${process.env.PATH}`;
  return {
    /** What happens from now on. It forgets earlier requests. */
    async play(scenes: Scene[]): Promise<void> {
      await writeFile(join(bin, "scenes.json"), JSON.stringify(scenes));
      await writeFile(join(bin, "requests.jsonl"), "");
    },
    async release(name: string): Promise<void> {
      await writeFile(join(bin, name), "");
    },
    async requests(): Promise<Request[]> {
      return (await readFile(join(bin, "requests.jsonl"), "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}
