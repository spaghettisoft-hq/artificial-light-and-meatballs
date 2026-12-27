// A pretend command line agent. See fake-agents.ts.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const [, , tool, bin, ...args] = process.argv;
const option = (name) => args[args.indexOf(name) + 1];
const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const pieces = (text) => text.match(/[\s\S]{1,12}/g) ?? [];

/** The question it is working on was taken back. */
let isStopped = false;

async function playScene({ prompt, role, pictures, url, extra = {} }) {
  const path = join(bin, "scenes.json");
  const scenes = JSON.parse(readFileSync(path, "utf8"));
  const at = scenes.findIndex((one) => (!one.tool || one.tool === tool) && prompt.includes(one.when ?? ""));
  const scene = scenes[at] ?? { fail: "nobody told this fake what to do" };
  if (scene.once) writeFileSync(path, JSON.stringify(scenes.toSpliced(at, 1)));
  const heard = [];
  let change = "";
  for (const call of scene.calls ?? []) {
    const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: call.name, arguments: JSON.parse(JSON.stringify(call.args).replaceAll("$CHANGE", change)) } };
    const answer = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const text = answer.result?.content?.[0]?.text ?? JSON.stringify(answer);
    change = /change=(\S+)/.exec(text)?.[1] ?? change;
    heard.push(text);
  }
  const keys = Object.keys(process.env).filter((name) => name.endsWith("_API_KEY"));
  appendFileSync(join(bin, "requests.jsonl"), `${JSON.stringify({ tool, args, prompt, role, pictures, heard, keys, pid: process.pid, ...extra })}\n`);
  isStopped = false;
  while (scene.waitFor && !existsSync(join(bin, scene.waitFor)) && !isStopped) await new Promise((resolve) => setTimeout(resolve, 20));
  if (scene.hang) await new Promise(() => setInterval(() => undefined, 1_000));
  return { ...scene, text: typeof scene.say === "string" ? scene.say : JSON.stringify(scene.say) };
}

// Asked who is signed in, and not for an answer.
if (args[0] === "auth" || args[0] === "models") {
  const isOut = JSON.parse(readFileSync(join(bin, "scenes.json"), "utf8")).some(({ signedOut }) => signedOut === tool);
  if (tool === "agy" && !isOut) console.log("Fetching available models...\ngemini-4-neon-low\tGemini Neon (Low)");
  process.exit(isOut ? 1 : 0);
}

const input = createInterface({ input: process.stdin });

if (tool === "claude") {
  const lines = [];
  let more = () => undefined;
  let isOver = false;
  // It hears that it should stop also while it is at work.
  input.on("line", (line) => {
    if (JSON.parse(line).type === "control_request") isStopped = true;
    else lines.push(line);
    more();
  });
  input.on("close", () => {
    isOver = true;
    more();
  });
  while (!isOver || lines.length > 0) {
    if (lines.length === 0) {
      await new Promise((resolve) => (more = resolve));
      continue;
    }
    const { content } = JSON.parse(lines.shift()).message;
    const shaped = args.includes("--json-schema");
    const url = JSON.parse(option("--mcp-config")).mcpServers.alm?.url;
    const scene = await playScene({ prompt: content.at(-1).text, role: option("--system-prompt"), pictures: content.length - 1, url });
    const servers = url ? [{ name: "alm", status: "connected" }] : [];
    print({ type: "system", subtype: "init", tools: [...(shaped ? ["StructuredOutput"] : []), ...(scene.extraTool ? [scene.extraTool] : [])], mcp_servers: servers });
    if (isStopped) print({ type: "result", subtype: "error_during_execution", is_error: true });
    else if (scene.fail) print({ type: "result", subtype: "error", is_error: true, result: scene.fail });
    else {
      const event = (value) => print({ type: "stream_event", event: value });
      event({ type: "content_block_start", index: 0, content_block: shaped ? { type: "tool_use", name: "StructuredOutput" } : { type: "text" } });
      for (const piece of pieces(scene.text)) event({ type: "content_block_delta", index: 0, delta: shaped ? { partial_json: piece } : { text: piece } });
      print({ type: "result", subtype: "success", is_error: false, result: scene.text, ...(shaped && { structured_output: scene.say }) });
    }
  }
} else if (tool === "codex") {
  let role = "";
  for await (const line of input) {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") print({ id, result: {} });
    if (method === "thread/start") {
      role = params.baseInstructions;
      print({ id, result: { thread: { id: "t1" } } });
    }
    // Without a scene that says so, it won't tell how much is left.
    if (method === "account/rateLimits/read") print({ id, result: JSON.parse(readFileSync(join(bin, "scenes.json"), "utf8")).find(({ left }) => left)?.left ?? {} });
    if (method !== "turn/start") continue;
    const setting = args.find((one) => one.startsWith("mcp_servers.alm.url="));
    const pictures = params.input.length - 1;
    const scene = await playScene({ prompt: params.input.at(-1).text, role, pictures, url: setting && JSON.parse(setting.split("url=")[1]), extra: { images: params.input.flatMap(({ path }) => path ?? []) } });
    if (scene.fail) {
      print({ method: "turn/completed", params: { turn: { status: "failed", error: { message: scene.fail, codexErrorInfo: "other" } } } });
      continue;
    }
    if (scene.drawsNoMore) print({ method: "item/completed", params: { item: { type: "imageGeneration", id: "i1", status: "failed", failure: { type: "usageLimitExceeded", resetsAt: scene.drawsNoMore } } } });
    if (scene.draw) print({ method: "item/completed", params: { item: { type: "imageGeneration", id: "i1", status: "completed", failure: null, result: scene.draw, generationId: null } } });
    print({ method: "item/started", params: { item: { type: "agentMessage", text: "" } } });
    for (const delta of pieces(scene.text)) print({ method: "item/agentMessage/delta", params: { delta } });
    print({ method: "item/completed", params: { item: { type: "agentMessage", text: scene.text } } });
    print({ method: "turn/completed", params: { turn: { status: "completed", error: null } } });
  }
} else if (option("-p") === "/usage") {
  // It says what is left without asking a model. Without a scene that says so, it says nothing of use.
  const left = JSON.parse(readFileSync(join(bin, "scenes.json"), "utf8")).find(({ geminiLeft }) => geminiLeft)?.geminiLeft;
  const buckets = (left ?? []).map(({ window, fraction, resets }) => ({ id: `gemini-${window}`, window, remaining_fraction: fraction, reset_time: resets ?? "1970-01-01T00:00:00Z" }));
  print({ status: "SUCCESS", response: "", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets }, { name: "Others", buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0 }] }] } } });
} else {
  const role = readFileSync(".agents/agents/alm.md", "utf8");
  let url;
  try {
    url = JSON.parse(readFileSync(".agents/plugins/alm/mcp_config.json", "utf8")).mcpServers.alm.url;
  } catch {
    // This run has no tools.
  }
  const [, listed = "none", aspect, words] = /^FILES\n([\s\S]*?)\nASPECT (.*)\nWORDS\n([\s\S]*)$/.exec(option("-p")) ?? [];
  const files = listed === "none" ? [] : listed.split("\n");
  // The files are gone when the job is over, so what was in them is looked at now.
  const scene = await playScene({ prompt: option("-p"), role, pictures: files.length, url, extra: { files: files.map((path) => readFileSync(path).toString("base64")) } });
  if (scene.fail) {
    process.stderr.write(`${scene.fail}\n`);
    process.exit(1);
  }
  const conversation = scene.conversation ?? randomUUID();
  print({ event: "init", conversation_id: conversation });
  if (scene.draw) {
    // As the real one does: a folder for each run, with the picture and what its tool was told, as JSON inside of JSON.
    const run = join(bin, "brain", conversation);
    mkdirSync(join(run, ".system_generated/logs"), { recursive: true });
    scene.text = join(run, "a_picture_1.png");
    writeFileSync(scene.text, Buffer.from(scene.draw, "base64"));
    const args = { AspectRatio: JSON.stringify(scene.shape ?? aspect), ImagePaths: JSON.stringify(files.slice(0, scene.takes)), Prompt: JSON.stringify(scene.tells ?? words) };
    if (!scene.forgets) writeFileSync(join(run, ".system_generated/logs/transcript_full.jsonl"), `${JSON.stringify({ step_index: 1, tool_calls: [{ name: "generate_image", args }] })}\n${JSON.stringify({ step_index: 2 })}\n`);
  }
  for (const piece of pieces(scene.text)) print({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: piece } });
  print({ event: "result", result: { status: "SUCCESS", response: scene.text } });
}
