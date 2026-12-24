import * as z from "zod/mini";
import { startChild } from "./child.ts";
import { troubleFrom } from "./trouble.ts";
import { AgentError, type Model, type Runner } from "./types.ts";

/** Everything Codex can do besides talk. Its own code runner stays on only to reach ALM's tools. */
export const OFF = [
  "shell_tool", "unified_exec", "apps", "browser_use", "browser_use_external", "in_app_browser", "computer_use", "image_generation", "multi_agent",
  "plugins", "remote_plugin", "tool_suggest", "skill_search", "skill_mcp_dependency_install", "goals", "sleep_tool", "view_image", "hooks",
];

const message = z.object({
  id: z.optional(z.number()),
  method: z.optional(z.string()),
  error: z.optional(z.object({ message: z.string() })),
  result: z.optional(z.looseObject({ thread: z.optional(z.object({ id: z.string() })) })),
  params: z.optional(
    z.object({
      delta: z.optional(z.string()),
      item: z.optional(z.looseObject({ type: z.string(), text: z.optional(z.string()) })),
      turn: z.optional(z.object({ status: z.string(), error: z.nullish(z.object({ message: z.string(), codexErrorInfo: z.unknown() })) })),
    }),
  ),
});

/**
 * Speaks to `codex app-server`, because `codex exec` only shows an answer once all of it is there.
 * Both use the same sign-in and the same models.
 */
export const codex: Runner = async (ask, { folder, signal }) => {
  const off = ask.tools ? OFF : [...OFF, "code_mode_host"];
  const more = ask.tools ? { "mcp_servers.alm.url": ask.tools, "mcp_servers.alm.default_tools_approval_mode": "approve" } : {};
  let soFar = "";
  let answer = "";
  for await (const { method, params } of turn({ ...ask, off, more }, { folder, signal })) {
    if (method === "item/started" && params?.item?.type === "agentMessage") {
      soFar = "";
    } else if (method === "item/agentMessage/delta" && params?.delta) {
      ask.onText?.((soFar += params.delta));
    } else if (method === "item/completed" && params?.item?.type === "agentMessage") {
      answer = params.item.text ?? "";
    }
  }
  return answer;
};

type Turn = {
  model: Pick<Model, "model" | "effort">;
  role: string;
  prompt: string;
  images?: readonly string[];
  schema?: object;
  off: readonly string[];
  more?: Record<string, string>;
  /** Looks at what is left of the subscription first. It throws when this turn has to wait. */
  checkLeft?: (left: unknown) => void;
};
type Heard = z.infer<typeof message>;

/** One question and everything Codex says about it, until it is done. */
export async function* turn(ask: Turn, { folder, signal }: { folder: string; signal: AbortSignal }): AsyncGenerator<Heard, void> {
  await using child = startChild({
    command: "codex",
    args: [
      "app-server",
      ...ask.off.flatMap((feature) => ["--disable", feature]),
      ...settings({
        web_search: "disabled", project_doc_max_bytes: 0, include_permissions_instructions: false, include_apps_instructions: false,
        include_environment_context: false, "skills.include_instructions": false, ...ask.more,
      }),
    ],
    folder,
    signal,
  });
  const send = (id: number, method: string, params?: object): void => child.write({ id, method, ...(params && { params }) });
  const begin = (): void =>
    send(2, "thread/start", { model: ask.model.model, cwd: folder, approvalPolicy: "never", sandbox: "read-only", ephemeral: true, baseInstructions: ask.role });
  send(1, "initialize", { clientInfo: { name: "alm", title: "ALM", version: "1" }, capabilities: null });
  for await (const line of child.lines) {
    const read = message.safeParse(line);
    if (!read.success) continue;
    const { id, method, error, result, params } = read.data;
    if (error) throw troubleFrom("openai", error.message);
    if (id !== undefined && method) {
      // Nobody is here to approve anything.
      child.write({ id, error: { code: -32601, message: "Not available." } });
    } else if (id === 1) {
      child.write({ method: "initialized" });
      if (ask.checkLeft) send(4, "account/rateLimits/read");
      else begin();
    } else if (id === 4) {
      ask.checkLeft?.(result);
      begin();
    } else if (id === 2) {
      const pictures = (ask.images ?? []).map((path) => ({ type: "localImage", path }));
      const input = [...pictures, { type: "text", text: ask.prompt, text_elements: [] }];
      send(3, "turn/start", { threadId: result?.thread?.id, input, effort: ask.model.effort, outputSchema: ask.schema ?? null });
    } else if (method === "turn/completed") {
      const wrong = params?.turn?.error;
      if (wrong) throw troubleFrom("openai", `${JSON.stringify(wrong.codexErrorInfo)} ${wrong.message}`);
      if (params?.turn?.status !== "completed") throw new AgentError("broken", "Codex stopped before it finished.");
      return;
    } else {
      yield read.data;
    }
  }
  throw troubleFrom("openai", (await child.closed).said);
}

/** What is left of the subscription, as Codex says it. Asking uses none of it. */
export async function readLeft({ folder, signal }: { folder: string; signal: AbortSignal }): Promise<unknown> {
  await using child = startChild({ command: "codex", args: ["app-server", ...OFF.flatMap((feature) => ["--disable", feature])], folder, signal });
  child.write({ id: 1, method: "initialize", params: { clientInfo: { name: "alm", title: "ALM", version: "1" }, capabilities: null } });
  for await (const line of child.lines) {
    const read = message.safeParse(line);
    if (!read.success) continue;
    const { id, error, result } = read.data;
    if (error) throw troubleFrom("openai", error.message);
    if (id === 1) {
      child.write({ method: "initialized" });
      child.write({ id: 4, method: "account/rateLimits/read" });
    } else if (id === 4) return result;
  }
  throw troubleFrom("openai", (await child.closed).said);
}

const settings = (values: Record<string, string | number | boolean>): string[] =>
  Object.entries(values).flatMap(([name, value]) => ["-c", `${name}=${JSON.stringify(value)}`]);
