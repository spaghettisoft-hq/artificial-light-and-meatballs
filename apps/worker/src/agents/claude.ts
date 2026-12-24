import { readFile } from "node:fs/promises";
import * as z from "zod/mini";
import type { ModelAsk } from "../providers/types.ts";
import { startChild } from "./child.ts";
import { troubleFrom } from "./trouble.ts";
import { AgentError, type Runner } from "./types.ts";

export const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("system"), subtype: z.string(), tools: z.optional(z.array(z.string())), mcp_servers: z.optional(z.array(z.object({ name: z.string() }))) }),
  z.object({
    type: z.literal("stream_event"),
    event: z.object({
      type: z.string(),
      content_block: z.optional(z.object({ type: z.string(), name: z.optional(z.string()) })),
      delta: z.optional(z.object({ text: z.optional(z.string()), partial_json: z.optional(z.string()) })),
    }),
  }),
  z.object({ type: z.literal("rate_limit_event"), rate_limit_info: z.object({ status: z.string(), resetsAt: z.optional(z.number()) }) }),
  z.object({ type: z.literal("result"), is_error: z.boolean(), subtype: z.string(), result: z.optional(z.string()), structured_output: z.optional(z.unknown()) }),
]);

const ANSWER_TOOL = "StructuredOutput";

/** Claude as somebody with only the words it is given, and ALM's tools when it has a server for them. */
export const bareClaude = ({ model, effort }: ModelAsk["model"], role: string, servers: object = {}): string[] => [
  "-p", "--model", model, "--effort", effort, "--system-prompt", role,
  // No built-in tools, and none of this Mac's settings, skills, hooks, memory or servers.
  "--tools", "", "--allowedTools", "mcp__alm", "--permission-mode", "dontAsk", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
  "--strict-mcp-config", "--mcp-config", JSON.stringify({ mcpServers: servers }),
  "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
];

export const claude: Runner = async (ask, { folder, signal }) => {
  const servers = ask.tools ? { alm: { type: "http", url: ask.tools } } : {};
  await using child = startChild({
    command: "claude",
    args: [
      ...bareClaude(ask.model, ask.role, servers),
      ...(ask.schema ? ["--json-schema", JSON.stringify(ask.schema)] : []),
    ],
    folder,
    signal,
  });
  const pictures = await Promise.all((ask.images ?? []).map(async (path) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: await readFile(path, "base64") } })));
  child.write({ type: "user", message: { role: "user", content: [...pictures, { type: "text", text: ask.prompt }] } });
  child.endInput();

  let soFar = "";
  let isAnswer = false;
  let resetsAt: Date | undefined;
  for await (const line of child.lines) {
    const read = event.safeParse(line);
    if (!read.success) continue;
    const said = read.data;
    if (said.type === "system" && said.subtype === "init") {
      checkTools([...(said.tools ?? []), ...(said.mcp_servers ?? []).map(({ name }) => `mcp__${name}__`)]);
    } else if (said.type === "rate_limit_event" && said.rate_limit_info.status === "rejected") {
      resetsAt = said.rate_limit_info.resetsAt ? new Date(said.rate_limit_info.resetsAt * 1000) : undefined;
    } else if (said.type === "stream_event") {
      const { content_block: block, delta } = said.event;
      if (said.event.type === "content_block_start") {
        isAnswer = ask.schema ? block?.name === ANSWER_TOOL : block?.type === "text";
        if (isAnswer) soFar = "";
      }
      const more = ask.schema ? delta?.partial_json : delta?.text;
      if (isAnswer && more) ask.onText?.((soFar += more));
    } else if (said.type === "result") {
      if (said.is_error) throw troubleFrom("claude", said.result ?? said.subtype, resetsAt);
      return ask.schema ? JSON.stringify(said.structured_output) : (said.result ?? "");
    }
  }
  throw troubleFrom("claude", (await child.closed).said, resetsAt);
};

/** The tool lists what it was given before it starts. Anything beyond ALM's own tools ends the run. */
export function checkTools(tools: readonly string[]): void {
  const extra = tools.filter((name) => name !== ANSWER_TOOL && !name.startsWith("mcp__alm__"));
  if (extra.length > 0) throw new AgentError("broken", "Claude was given tools it shouldn't have, so it was stopped.", { cause: extra.join(", ") });
}
