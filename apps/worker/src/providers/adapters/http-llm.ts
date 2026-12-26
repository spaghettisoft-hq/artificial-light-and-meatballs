import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { findJson } from "../../agents/partial.ts";
import type { Standing } from "../../agents/standing.ts";
import { AgentError, CantSee, type Trouble } from "../../agents/types.ts";
import { isSafeBaseUrl } from "../address.ts";
import { neverLeft, REFUSALS } from "../keyed.ts";
import type { Bill } from "../meter.ts";
import { isCounted, mostItCosts, type Usage, whatItCost } from "../tokens.ts";
import type { Access, Adapter, Limits, ModelAsk, ProviderEntry } from "../types.ts";

export type Picture = { mime: string; base64: string };
export type Question = Pick<ModelAsk, "model" | "role" | "prompt" | "schema"> & { pictures: readonly Picture[] };

/** What one event of an answer says. */
export type Piece = {
  text?: string | undefined;
  /** Why the model stopped. An answer without a `done` was cut off. */
  end?: "done" | "long" | "refused" | "other" | undefined;
  /** An error that came after a 200, as the provider wrote it. */
  error?: unknown;
  /** What it has used so far. It can come in parts, and a later number stands for an earlier one. */
  usage?: Usage | undefined;
};

/** How one kind of API is spoken to. The rest is the same for everybody, and is here. */
export type Wire = {
  /** How the key travels. Never in an address, because addresses end up in logs. */
  sign: (secret: string) => Record<string, string>;
  /** Something free that only a good key can read. */
  probePath: string;
  request: (question: Question) => { path: string; body: object };
  /** The longest answer that `request` allows, in tokens. What costs money needs one. */
  mostOutput: number;
  /** Throws when it makes no sense, because a piece that is skipped would be missing from the answer. */
  read: (said: unknown) => Piece;
};

const PROBE_MS = 15_000;
/** Far more than the longest answer, with all that is wrapped around each word. */
const MOST_BYTES = 50_000_000;
const MOST_ERROR_BYTES = 64_000;
const MOST_WORDS = 600;
/**
 * How the programs on this machine say that a model has no eyes. Each has words of its own, and some send them with a 400
 * and some with a 500. A picture of a kind they don't take is something else.
 */
const NO_EYES = /(?:not|n['’]t) support (?:images?|vision|multimodal)(?: inputs?)?(?![\w/]| formats?| types?)|(?:images?|vision|multimodal)(?: inputs?)? (?:is|are) not supported|missing data required for image input|not a (?:vision|multimodal) model/i;
/** A specific image format/MIME refusal is not a text-only model. */
const IMAGE_FORMAT = /(?:images?|vision|multimodal)(?: inputs?)? (?:formats?|types?)|image\//i;
/** Some say what an answer used only after its end. This is how long that is worth waiting for. */
const USAGE_MS = 5_000;

/** An adapter for a model behind an HTTP API. It never asks anything twice, because each question can cost something. */
export function httpLlm({ id, label, auth, billing, capabilities, locality, http }: ProviderEntry, access: Access, wire: Wire): Adapter {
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
    throw new Turned(response.status, refusal(response.status, said, response.headers.get("retry-after")));
  }

  /** Whatever went wrong, in a sentence, or the reason somebody stopped it. */
  function failure(error: unknown, signal: AbortSignal): unknown {
    const isLate = signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError";
    if (isLate || /TIMEOUT|TIMEDOUT/.test(codeOf(error))) return trouble("slow", `${label} took too long to answer.`);
    if (signal.aborted) return signal.reason;
    if (error instanceof AgentError) return error;
    if (error instanceof Turned) return error.said;
    if (error instanceof TooBig) return trouble("broken", `${label} answered with far too much, so it was stopped.`);
    return trouble("broken", `${label} can't be reached, or broke off.`, describe(error));
  }

  /** Only the director knows what they installed, so a model here that can't look at pictures is found out by asking it. */
  function withoutEyes(error: unknown, model: string): unknown {
    const cause = error instanceof AgentError ? String(error.cause) : "";
    if (locality !== "loopback" || !(error instanceof AgentError) || IMAGE_FORMAT.test(cause) || !NO_EYES.test(cause)) return error;
    return new CantSee("broken", `${model}, the local model in ${label}, can't look at pictures. Pick one there that can, such as a vision model, and try again.`, { cause: error.cause });
  }

  async function run(ask: ModelAsk, { signal, call: paid }: Pick<Limits, "signal" | "call">): Promise<string> {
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
    // What is wrong with the key is said before anything is set aside for it.
    headers();
    const charge = await setAside(ask.model.model, body, pictures, { paid, signal });

    let soFar = "";
    let end: Piece["end"];
    let usage: Usage = {};
    let bill: Bill = { outcome: "notSent" };
    const over = new AbortController();
    try {
      signal.throwIfAborted();
      // From here on the provider may have done all of it, until something else is known.
      bill = { outcome: "unknown" };
      const events = eventsOf(await call(path, AbortSignal.any([signal, over.signal]), body))[Symbol.asyncIterator]();
      for (;;) {
        const next = end === undefined ? await events.next() : await lastWords(events);
        if (!next || next.done) break;
        // The answer is whole by then, so whatever can't be read after its end is only a count that is missing.
        const piece = end === undefined ? read(next.value) : readOr(next.value);
        if (!piece) break;
        usage = { ...usage, ...piece.usage };
        // Whatever comes after the end is only about what it cost.
        if (end === undefined) {
          if (piece.error) throw refusal(statusOf(piece.error), JSON.stringify(piece.error));
          if (piece.text) {
            soFar += piece.text;
            ask.onText?.(soFar);
          }
          end = piece.end;
        }
        if (end !== undefined && (!charge || isCounted(usage))) break;
      }
      signal.throwIfAborted();
    } catch (error) {
      // The provider said no before it began, or never heard the question.
      const isCertain = (error instanceof Turned && REFUSALS.has(error.status)) || (error instanceof TypeError && neverLeft(error));
      if (isCertain) bill = { outcome: "notSent" };
      const found = failure(error, signal);
      throw pictures.length > 0 ? withoutEyes(found, ask.model.model) : found;
    } finally {
      over.abort();
      // An answer that ended is paid for, whether ALM can use it or not. Without a count it costs what was set aside.
      if (end !== undefined) bill = { outcome: "charged", actualHundredths: charge?.actual(usage) ?? 0 };
      await charge?.settle(bill);
    }
    if (end === "long") throw trouble("broken", `${label} ran out of room before its answer was done.`);
    if (end === "refused") throw trouble("broken", `${label} doesn't want to answer this.`);
    if (end !== "done") throw trouble("broken", `${label} stopped before it finished.`);
    if (!ask.schema) return soFar;
    const answer = findJson(soFar);
    if (answer === undefined) throw trouble("broken", `${label} answered with something that isn't JSON.`);
    return JSON.stringify(answer);
  }

  /** Sets the most that this question can cost aside, for somebody who is paid by use. Nothing goes out without it. */
  async function setAside(model: string, body: object, pictures: readonly Picture[], { paid, signal }: { paid: Limits["call"]; signal: AbortSignal }) {
    if (billing.kind !== "metered") return undefined;
    const prices = Object.hasOwn(billing.prices ?? {}, model) ? billing.prices?.[model] : undefined;
    if (!prices) throw trouble("broken", `Nobody knows what ${model || "that model"} costs at ${label}, so nothing was sent.`);
    if (!access.meter) throw trouble("broken", `Nobody is counting what ${label} costs, so nothing was sent.`);
    // Without a name for it, the same job would pay for it again after a crash.
    if (!paid) throw trouble("broken", `${label} is paid by use, and nothing says which call this is, so nothing was sent.`);
    const seen = new Set(pictures.map(({ base64 }) => base64));
    const text = JSON.stringify(body, (_key, value: unknown) => (typeof value === "string" && [...seen].some((one) => value.endsWith(one)) ? "" : value));
    const estimate = mostItCosts(prices, { text, pictures: pictures.length, mostOutput: wire.mostOutput });
    const { settle } = await access.meter.reserve(id, estimate, paid, signal);
    return { settle, actual: (usage: Usage) => whatItCost(prices, usage) ?? estimate };
  }

  function read(said: string): Piece {
    try {
      return wire.read(JSON.parse(said));
    } catch {
      throw trouble("broken", `${label} answered with something ALM can't read.`);
    }
  }

  function readOr(said: string): Piece | undefined {
    try {
      return read(said);
    } catch {
      return undefined;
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

  /** In the order that the program lists them. One that only turns words into numbers can't write. */
  async function installed(signal: AbortSignal): Promise<string[]> {
    try {
      const { data } = modelList.parse(await (await call("/models", signal)).json());
      return data.map((one) => one.id).filter((model) => !/embed/i.test(model));
    } catch (error) {
      throw failure(error, signal);
    }
  }

  const accepts = (["json", "images"] as const).filter((one) => capabilities.includes(one));
  return { id, unit: billing.unit, probe, models: { accepts, run, ...(locality === "loopback" && { installed }) } };
}

const modelList = z.object({ data: z.array(z.object({ id: z.string() })) });

/** The next event after the end of an answer, unless it takes too long or the connection is gone. */
async function lastWords(events: AsyncIterator<string>): Promise<IteratorResult<string> | undefined> {
  const next = events.next().catch(() => undefined);
  const late = new AbortController();
  try {
    return await Promise.race([next, sleep(USAGE_MS, undefined, { signal: late.signal }).catch(() => undefined)]);
  } finally {
    late.abort();
  }
}

/** It answered with an error instead of a 200. */
class Turned extends Error {
  readonly status: number;
  readonly said: AgentError;
  constructor(status: number, said: AgentError) {
    super(said.message);
    this.status = status;
    this.said = said;
  }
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
