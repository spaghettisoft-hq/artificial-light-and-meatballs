import { readFile } from "node:fs/promises";
import { findJson } from "../../agents/partial.ts";
import type { Standing } from "../../agents/standing.ts";
import { AgentError, type Trouble } from "../../agents/types.ts";
import { type Access, type Adapter, LOOPBACK, type ModelAsk, type ProviderEntry } from "../types.ts";

export type Picture = { mime: string; base64: string };
export type Question = Pick<ModelAsk, "model" | "role" | "prompt" | "schema"> & { pictures: readonly Picture[] };

/** What one event of an answer says. */
export type Piece = {
  text?: string | undefined;
  /** Why the model stopped. An answer without a `done` was cut off. */
  end?: "done" | "long" | "refused" | "other" | undefined;
  /** An error that came after a 200, as the provider wrote it. */
  error?: unknown;
};

/** How one kind of API is spoken to. The rest is the same for everybody, and is here. */
export type Wire = {
  /** How the key travels. Never in an address, because addresses end up in logs. */
  sign: (secret: string) => Record<string, string>;
  /** Something free that only a good key can read. */
  probePath: string;
  request: (question: Question) => { path: string; body: object };
  /** Throws when it makes no sense, because a piece that is skipped would be missing from the answer. */
  read: (said: unknown) => Piece;
};

const PROBE_MS = 15_000;
/** Far more than the longest answer, with all that is wrapped around each word. */
const MOST_BYTES = 50_000_000;
const MOST_ERROR_BYTES = 64_000;
const MOST_WORDS = 600;

/** Whether a key and a script may go there: anywhere over https, and over plain http only on this machine. */
export function isSafeBaseUrl(address: string): boolean {
  const url = URL.parse(address);
  if (!url || url.username || url.password || /[?#]/.test(address) || address.endsWith("/")) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
}

/** An adapter for a model behind an HTTP API. It never asks anything twice, because each question can cost something. */
export function httpLlm({ id, label, auth, billing, capabilities, http }: ProviderEntry, access: Access, wire: Wire): Adapter {
  const baseUrl = http?.baseUrl ?? "";
  if (!isSafeBaseUrl(baseUrl)) throw new Error(`${label} has an address that ALM won't send anything to.`);
  // Somebody who needs no key is never given one.
  const secret = auth.kind === "apiKey" ? access.secret : undefined;
  const clean = cleanerFor(secret);

  const trouble = (kind: Trouble, message: string, cause?: string, until?: Date): AgentError =>
    new AgentError(kind, message, { ...(cause && { cause: clean(cause).slice(0, MOST_WORDS) }), until });

  function headers(): Record<string, string> {
    if (auth.kind !== "apiKey") return {};
    if (!secret) throw trouble("signIn", `${label} has no API key yet.`);
    // A header can't hold anything else, and the error for it would have the key in it.
    if (!/^[\x21-\x7e]+$/.test(secret)) throw trouble("signIn", `The API key for ${label} isn't one. Paste it again.`);
    return wire.sign(secret);
  }

  function refusal(status: number, said: string, retryAfter?: string | null): AgentError {
    // Google and xAI answer a wrong key with a 400.
    const isKey = status === 401 || status === 403 || (status === 400 && /API_KEY_INVALID|api key not valid|(incorrect|invalid) api key/i.test(said));
    if (isKey) return trouble("signIn", auth.kind === "apiKey" ? `${label} doesn't accept this API key.` : `${label} wants a sign-in, and ALM has none for it.`, said);
    if (status === 402) return trouble("limit", `${label} has no credit left.`, said);
    if (status === 429) {
      const until = /^\d{1,7}(\.\d+)?$/.test(retryAfter ?? "") ? new Date(Date.now() + Number(retryAfter) * 1000) : undefined;
      const time = until?.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
      return trouble("limit", `${label} takes no more questions ${time ? `until ${time}` : "for now"}.`, said, until);
    }
    if (status === 408) return trouble("slow", `${label} took too long to answer.`, said);
    return trouble("broken", status >= 500 ? `${label} had a problem and answered ${status}.` : `${label} turned the question down with a ${status}.`, said);
  }

  /** The successful response, or a throw. */
  async function call(path: string, signal: AbortSignal, body?: object): Promise<Response> {
    const response = await fetch(baseUrl + path, {
      method: body ? "POST" : "GET",
      headers: { ...headers(), ...(body && { "content-type": "application/json", accept: "text/event-stream, application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
      // Following one could hand the key, or the script, to somebody else.
      redirect: "error",
      signal,
    });
    if (response.ok) return response;
    // The status alone says enough when the rest gets lost.
    const said = await beginningOf(response).catch(() => "");
    signal.throwIfAborted();
    throw refusal(response.status, said, response.headers.get("retry-after"));
  }

  /** Whatever went wrong, in a sentence, or the reason somebody stopped it. */
  function failure(error: unknown, signal: AbortSignal): unknown {
    const isLate = signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError";
    if (isLate || /TIMEOUT|TIMEDOUT/.test(codeOf(error))) return trouble("slow", `${label} took too long to answer.`);
    if (signal.aborted) return signal.reason;
    if (error instanceof AgentError) return error;
    if (error instanceof TooBig) return trouble("broken", `${label} answered with far too much, so it was stopped.`);
    return trouble("broken", `${label} can't be reached, or broke off.`, describe(error));
  }

  async function run(ask: ModelAsk, { signal }: { signal: AbortSignal }): Promise<string> {
    signal.throwIfAborted();
    // What it can't do is said before anything is paid for.
    if (ask.tools) throw trouble("broken", `${label} can't use ALM's tools. Give this role another model.`);
    if (ask.images?.length && !capabilities.includes("images")) throw trouble("broken", `${label} can't be shown pictures. Give this role another model.`);
    if (ask.schema && !capabilities.includes("json")) throw trouble("broken", `${label} can't answer in a fixed shape. Give this role another model.`);
    const pictures = await Promise.all((ask.images ?? []).map(async (path) => {
      const bytes = await readFile(path).catch(() => undefined);
      const mime = bytes && mimeOf(bytes);
      if (!mime) throw trouble("broken", "One of the pictures can't be opened, or is a kind that models can't look at.");
      return { mime, base64: bytes.toString("base64") };
    }));
    const { path, body } = wire.request({ model: ask.model, role: ask.role, prompt: ask.prompt, pictures, ...(ask.schema && { schema: ask.schema }) });

    let soFar = "";
    let end: Piece["end"];
    try {
      for await (const said of eventsOf(await call(path, signal, body))) {
        const piece = read(said);
        if (piece.error) throw refusal(statusOf(piece.error), JSON.stringify(piece.error));
        if (piece.text) {
          soFar += piece.text;
          ask.onText?.(soFar);
        }
        if ((end = piece.end)) break;
      }
      signal.throwIfAborted();
    } catch (error) {
      throw failure(error, signal);
    }
    if (end === "long") throw trouble("broken", `${label} ran out of room before its answer was done.`);
    if (end === "refused") throw trouble("broken", `${label} doesn't want to answer this.`);
    if (end !== "done") throw trouble("broken", `${label} stopped before it finished.`);
    if (!ask.schema) return soFar;
    const answer = findJson(soFar);
    if (answer === undefined) throw trouble("broken", `${label} answered with something that isn't JSON.`);
    return JSON.stringify(answer);
  }

  function read(said: string): Piece {
    try {
      return wire.read(JSON.parse(said));
    } catch {
      throw trouble("broken", `${label} answered with something ALM can't read.`);
    }
  }

  async function probe(stopped: AbortSignal): Promise<Standing> {
    stopped.throwIfAborted();
    const signal = AbortSignal.any([stopped, AbortSignal.timeout(PROBE_MS)]);
    const standing = (state: Standing["state"], says: string, until?: Date): Standing => ({ state, says, until: until?.toISOString() ?? null, checkedAt: new Date().toISOString() });
    try {
      const response = await call(wire.probePath, signal);
      await response.body?.cancel();
      return standing("ready", `${label} works.`);
    } catch (error) {
      // Whoever stopped it learns nothing about the provider.
      stopped.throwIfAborted();
      const found = failure(error, signal);
      if (!(found instanceof AgentError)) return standing("broken", `${label} can't be checked now.`);
      return standing(found.trouble === "slow" ? "broken" : found.trouble, found.message, found.until);
    }
  }

  return { id, unit: billing.unit, probe, models: { accepts: (["json", "images"] as const).filter((one) => capabilities.includes(one)), run } };
}

class TooBig extends Error {}

/** The data of each server-sent event. An answer that comes in one piece is one event. */
async function* eventsOf(response: Response): AsyncGenerator<string> {
  const isWhole = !response.headers.get("content-type")?.includes("text/event-stream");
  const whole: string[] = [];
  let data: string[] = [];
  let rest = "";
  for await (const text of textOf(response)) {
    if (isWhole) {
      whole.push(text);
      continue;
    }
    const lines = text.split("\n");
    lines[0] = rest + lines[0];
    rest = lines.pop() ?? "";
    for (const line of lines.map((one) => one.replace(/\r$/, ""))) {
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      // An empty line ends an event. Names, ids and comments that keep the connection open don't matter here.
      if (line !== "" || data.length === 0) continue;
      const event = data.join("\n");
      data = [];
      if (event === "[DONE]") return;
      yield event;
    }
  }
  if (isWhole) yield whole.join("");
}

async function* textOf(response: Response): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let size = 0;
  for await (const bytes of response.body ?? []) {
    size += bytes.length;
    if (size > MOST_BYTES) throw new TooBig();
    yield decoder.decode(bytes, { stream: true });
  }
}

async function beginningOf(response: Response): Promise<string> {
  let said = "";
  for await (const text of textOf(response)) if ((said += text).length > MOST_ERROR_BYTES) break;
  return said;
}

/** Takes the key out of somebody else's words, as it is and as it could travel. */
function cleanerFor(secret: string | undefined): (words: string) => string {
  if (!secret) return (words) => words;
  const base64 = Buffer.from(secret).toString("base64");
  const forms = [secret, wellFormed(secret), base64, base64.replace(/=+$/, ""), Buffer.from(secret).toString("base64url"), JSON.stringify(secret).slice(1, -1)];
  const any = new RegExp([...new Set(forms)].sort((a, b) => b.length - a.length).map((form) => form.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|"), "gi");
  return (words) => words.replace(any, "…");
}

const wellFormed = (secret: string): string => encodeURIComponent(secret.toWellFormed());

/** The kinds that every one of these APIs looks at. */
function mimeOf(bytes: Buffer): string | undefined {
  const begins = bytes.toString("latin1", 0, 12);
  if (begins.startsWith("\x89PNG")) return "image/png";
  if (begins.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^RIFF[^]{4}WEBP/.test(begins)) return "image/webp";
  return undefined;
}

/** The status an error would have had, if it hadn't come in the middle of an answer. */
function statusOf(error: unknown): number {
  const { code, type, status } = (typeof error === "object" && error !== null ? error : {}) as Record<string, unknown>;
  const known = Number(code);
  if (known >= 400 && known < 600) return known;
  const words = `${code} ${type} ${status}`;
  if (/rate_limit|insufficient_quota|RESOURCE_EXHAUSTED/i.test(words)) return 429;
  if (/billing/i.test(words)) return 402;
  if (/authentication|permission|invalid_api_key|UNAUTHENTICATED/i.test(words)) return 401;
  return 500;
}

const codeOf = (error: unknown): string => {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return `${code} ${cause?.code}`;
};
const describe = (error: unknown): string => (error instanceof Error ? [error.message, error.cause instanceof Error && error.cause.message].filter(Boolean).join(": ") : String(error));
