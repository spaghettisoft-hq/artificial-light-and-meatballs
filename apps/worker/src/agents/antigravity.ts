import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { startChild } from "./child.ts";
import { troubleFrom } from "./trouble.ts";
import { AgentError, type Model, type Runner } from "./types.ts";

const event = z.discriminatedUnion("event", [
  z.object({ event: z.literal("init"), conversation_id: z.string() }),
  z.object({ event: z.literal("step_update"), step_update: z.object({ step_index: z.number(), step_type: z.string(), text_delta: z.optional(z.string()) }) }),
  z.object({ event: z.literal("result"), result: z.object({ status: z.string(), response: z.optional(z.string()), error: z.optional(z.unknown()) }) }),
]);

const AGENT = "alm";

type Question = {
  model: Pick<Model, "model" | "effort">;
  role: string;
  prompt: string;
  /** The address of ALM's tools. */
  tools?: string | undefined;
  /** The only tools of its own that it gets. Usually none. */
  own?: readonly string[];
  /** Its own settings, for this one question. */
  settings?: Record<string, unknown>;
  onText?: ((soFar: string) => void) | undefined;
  /** Waits until it is gone, for somebody who reads what it wrote down. */
  isPatient?: boolean;
};

/**
 * One question to Antigravity. An agent described in the run's own folder gets only the tools that file lists.
 * `conversation` is the name of the folder where it keeps what it makes.
 */
export async function askAntigravity({ model, role, prompt, tools, own = [], settings = {}, onText, isPatient = false }: Question, { folder, signal }: { folder: string; signal: AbortSignal }): Promise<{ answer: string; conversation: string }> {
  await describeAgent(folder, role, tools, own);
  await using child = startChild({
    command: "agy",
    args: [
      "--agent", AGENT, "--model", `${model.model}-${model.effort}`, "--disable-slash-commands", "--output-format", "stream-json",
      "--settings", JSON.stringify({ ...settings, permissions: { allow: tools ? ["mcp(alm_alm/*)"] : [] } }),
      "-p", prompt,
    ],
    folder,
    signal,
  });
  child.endInput();
  let conversation = "";
  let soFar = "";
  let step = -1;
  for await (const line of child.lines) {
    const read = event.safeParse(line);
    if (!read.success) continue;
    if (read.data.event === "init") {
      conversation = read.data.conversation_id;
      continue;
    }
    if (read.data.event === "result") {
      const { status, response, error } = read.data.result;
      if (status !== "SUCCESS") throw troubleFrom("google", `${status} ${JSON.stringify(error ?? "")} ${response ?? ""}`);
      if (isPatient) await child.closed;
      // What it said between tool calls comes first. The answer is the last thing it said.
      return { answer: soFar || (response ?? ""), conversation };
    }
    const { step_index: index, step_type: type, text_delta: more } = read.data.step_update;
    if (type !== "agent_response" || !more) continue;
    if (index !== step) soFar = "";
    step = index;
    onText?.((soFar += more));
  }
  throw troubleFrom("google", (await child.closed).said);
}

/** Its `--json-schema` writes the whole answer twice, so the shape goes in the prompt instead and is checked afterwards. */
export const antigravity: Runner = async (ask, limits) => {
  if (ask.images?.length) throw new AgentError("broken", "Antigravity can't be shown pictures here. Give this role another model.");
  const prompt = ask.schema ? `${ask.prompt}\n\nAnswer with one JSON object and nothing else. It has to fit this JSON Schema:\n${JSON.stringify(ask.schema)}` : ask.prompt;
  return (await askAntigravity({ model: ask.model, role: ask.role, prompt, tools: ask.tools, onText: ask.onText }, limits)).answer;
};

async function describeAgent(folder: string, role: string, tools: string | undefined, own: readonly string[]): Promise<void> {
  const facts = ["name: alm", "description: Works on films in ALM.", "mainAgent: true", "subagent: false", `inheritMcp: ${Boolean(tools)}`, `tools: [${own.join(", ")}]`];
  await mkdir(join(folder, ".agents/agents"), { recursive: true });
  await writeFile(join(folder, ".agents/agents", `${AGENT}.md`), `---\n${facts.join("\n")}\n---\n${role}\n`);
  if (!tools) return;
  const plugin = join(folder, ".agents/plugins/alm");
  await mkdir(plugin, { recursive: true });
  await writeFile(join(plugin, "plugin.json"), JSON.stringify({ name: "alm", version: "1.0.0", description: "ALM's tools" }));
  await writeFile(join(plugin, "mcp_config.json"), JSON.stringify({ mcpServers: { alm: { url: tools } } }));
}
