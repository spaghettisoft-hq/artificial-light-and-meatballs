import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { Away, backoff } from "../http.ts";
import type { JobContext } from "../job.ts";
import { detail, log } from "../log.ts";

/** What an agent did to the film, in order. */
export type Edit = { changeId: string; label: string; sceneId?: string };

type Arguments = Record<string, unknown>;
type Call = { name: string; args: Arguments };

export type Rules = {
  /** The job this is for. Its calls stop when it does. */
  job: Pick<JobContext, "http" | "signal" | "confirm">;
  /** How ALM signs what the agent does. */
  signature: string;
  projectId: string;
  tools: ReadonlySet<string>;
  /** Says why a call may not go through, or changes it on its way. */
  review?: (call: Call, edits: readonly Edit[]) => Promise<string | undefined>;
  onCall?: (call: Call) => void;
  /** Runs after a call went through. */
  onDone?: (call: Call) => void;
  /** Whether an id belongs to this project. The agent may also use any id that a tool gave it here. */
  knows: (id: string) => boolean;
};

/** Together about 15 seconds, which is more than a start takes. */
const TRIES = 6;

const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const ANY_ID = new RegExp(uuid, "g");
const request = z.object({ id: z.optional(z.unknown()), method: z.string(), params: z.optional(z.looseObject({ name: z.optional(z.string()), arguments: z.optional(z.record(z.string(), z.unknown())) })) });
const listed = z.looseObject({ result: z.looseObject({ tools: z.array(z.looseObject({ name: z.string() })) }) });
const called = z.object({ result: z.object({ isError: z.optional(z.boolean()), content: z.array(z.object({ text: z.optional(z.string()) })) }) });

/**
 * ALM's own tools for one run of one agent, and nothing more. It sits between the agent and `/mcp`,
 * keeps it to one project and to the tools its job needs, and writes down every change it makes.
 * The same rules hold for every vendor, whatever its own tool can and can't restrict.
 */
export class Desk {
  readonly edits: Edit[] = [];
  /** Something other than reading went through: an edit, or a job it started. */
  private hasActed = false;
  /** Calls that may change something and have no answer yet. One whose answer got lost stays here. */
  private unanswered = 0;
  private readonly given = new Set<string>();
  private readonly closed = new AbortController();
  private readonly rules: Rules;
  private readonly server = createServer((incoming, response) => void this.answer(incoming, response));
  private readonly key = `/${crypto.randomUUID()}`;

  private constructor(rules: Rules) {
    this.rules = rules;
  }

  static async open(rules: Rules): Promise<Desk> {
    const desk = new Desk(rules);
    await new Promise<void>((resolve, reject) => desk.server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return desk;
  }

  /** Whether doing it all again could do something twice. */
  get mayHaveActed(): boolean {
    return this.hasActed || this.unanswered > 0;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}${this.key}`;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.closed.abort(new Error("The agent has left."));
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  private async answer(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body?: string): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body);
    };
    if (incoming.url !== this.key) return send(404);
    if (incoming.method !== "POST") return send(405);
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString());
      const { id, method, params } = request.parse(body);
      if (method !== "tools/call") {
        const { status, text } = await this.pass(incoming, body);
        return send(status, method === "tools/list" ? this.onlyOurs(text) : text);
      }
      const call = { name: params?.name ?? "", args: params?.arguments ?? {} };
      const refusal = await this.refuse(call);
      if (refusal) return send(200, JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: refusal }], isError: true } }));
      this.rules.onCall?.(call);
      // The studio says whether this job is still ours before anything changes.
      await this.rules.job.confirm();
      const isWrite = !READS.has(call.name);
      if (isWrite) this.unanswered++;
      const { status, text } = await this.pass(incoming, { ...(body as object), params: { ...params, arguments: call.args } });
      if (isWrite) {
        // An answer nobody can read throws here, and the call stays unanswered.
        this.hasActed ||= !isRefusal(text);
        this.unanswered--;
      }
      this.writeDown(call, text);
      send(status, text);
    } catch (error) {
      log("the agent's desk broke", { error: detail(error) });
      send(500, JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "ALM can't be reached. That may have worked all the same, so read the scene before you try it again." } }));
    }
  }

  private async pass(incoming: IncomingMessage, body: unknown): Promise<{ status: number; text: string }> {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", "x-alm-agent": this.rules.signature };
    for (const name of ["mcp-protocol-version", "mcp-method", "mcp-name"]) {
      const value = incoming.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    const { http } = this.rules.job;
    const signal = AbortSignal.any([this.rules.job.signal, this.closed.signal, AbortSignal.timeout(60_000)]);
    for (let attempt = 0; ; attempt++) {
      try {
        const answer = await http.fetch("/mcp", headers, { method: "POST", body: JSON.stringify(body), signal });
        return { status: answer.status, text: await answer.text() };
      } catch (error) {
        // ALM starts again, and did nothing with this. Any other error may have come after it did.
        if (!(error instanceof Away) || attempt === TRIES) throw error;
        await sleep(backoff(attempt), undefined, { signal });
      }
    }
  }

  private onlyOurs(text: string): string {
    const read = listed.safeParse(JSON.parse(text));
    if (!read.success) return text;
    const { result } = read.data;
    return JSON.stringify({ ...read.data, result: { ...result, tools: result.tools.filter(({ name }) => this.rules.tools.has(name)) } });
  }

  private async refuse(call: Call): Promise<string | undefined> {
    const { tools, projectId, review } = this.rules;
    if (!tools.has(call.name)) return `You can't use ${call.name || "that"} for this.`;
    if (call.name === "find") call.args.projectId = projectId;
    if ("projectId" in call.args && call.args.projectId !== projectId) return "Stay in the project you were given.";
    const isForeign = idsIn(call.args).some((id) => !this.given.has(id) && !this.rules.knows(id));
    if (isForeign) return "One of those ids isn't in the project you were given.";
    return review?.(call, this.edits);
  }

  /** Every write ends with a receipt that names its change, and most link to the scene. */
  private writeDown({ name, args }: Call, text: string): void {
    const read = called.safeParse(JSON.parse(text));
    if (!read.success || read.data.result.isError) return;
    this.rules.onDone?.({ name, args });
    const said = read.data.result.content.map((one) => one.text ?? "").join("\n");
    for (const [id] of said.matchAll(ANY_ID)) this.given.add(id);
    const changeId = new RegExp(`\\bchange=(${uuid}) \\(undo`).exec(said)?.[1];
    if (!changeId || name === "update_note") return;
    const sceneId = new RegExp(`[?&]scene=(${uuid})`).exec(said)?.[1];
    this.edits.push({ changeId, label: typeof args.label === "string" ? args.label : (LABELS[name] ?? "Changed something"), ...(sceneId && { sceneId }) });
  }
}

/** Every id in a call, or only those it would change when `skip` names the fields that point elsewhere. */
export function idsIn(value: unknown, skip: readonly string[] = []): string[] {
  if (typeof value === "string") return value.match(ANY_ID) ?? [];
  if (Array.isArray(value)) return value.flatMap((one) => idsIn(one, skip));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([name, inside]) => (skip.includes(name) ? [] : idsIn(inside, skip)));
}

/** Only these change nothing. */
const READS = new Set(["read_project", "read_scene", "find", "list_notes", "list_characters", "list_takes", "list_cuts", "job_status", "history"]);

function isRefusal(text: string): boolean {
  const read = called.safeParse(JSON.parse(text));
  return read.success && read.data.result.isError === true;
}

const LABELS: Readonly<Record<string, string>> = {
  add_alternates: "Other ways to say it", add_note: "Left a note", add_character_note: "Added a character note", propose_shot: "Planned a shot",
  make_cut_version: "Made a new cut", request_spending: "Asked to spend", undo: "Undid a change",
};
