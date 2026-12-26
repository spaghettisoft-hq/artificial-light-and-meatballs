import type { Moderation } from "../../../web/src/protocol/kinds.ts";
import type { Standing } from "../agents/standing.ts";
import { JobError } from "../job.ts";
import { isSafeBaseUrl } from "./address.ts";
import { moderationFrom } from "./moderation.ts";
import { NotSent } from "./provider.ts";

/**
 * HTTP to a provider that takes an API key. It never tries anything twice. Its errors are sentences of its own,
 * without what caused them, because a provider may repeat the key in what it refuses.
 */
export type Keyed = {
  json: (path: string, call?: Call) => Promise<unknown>;
  /** The same with its status, for when a 200 and a 202 don't mean the same. With `anyStatus`, also what a refusal says. That is a string when it isn't JSON. */
  answer: (path: string, call?: Call) => Promise<{ status: number; said: unknown }>;
  file: (path: string, call?: Call) => Promise<{ bytes: Buffer; mime: string }>;
  /** Somebody else's words, on one line, short enough to show and without the key. */
  clean: (words: string) => string;
};
export type Call = {
  method?: "GET" | "POST" | "PUT";
  json?: unknown;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
  /** Gives back every answer that came whole, whatever its status is, for somebody who has to read a refusal before believing it. */
  anyStatus?: boolean;
};

export type Service = {
  label: string;
  baseUrl: string;
  secret: string | undefined;
  /** How the key travels. */
  sign: (secret: string) => Record<string, string>;
};

/** It didn't work. `status` is there when the provider answered. */
export class Trouble extends JobError {
  override name = "Trouble";
  readonly status: number | undefined;
  /** The provider said no, or never heard the question. Without this it may have done what it was asked. */
  readonly isCertain: boolean;
  /** The provider's filter had something against what was in it. */
  readonly moderation: Moderation | undefined;
  constructor(message: string, { status, isCertain = false, moderation }: { status?: number; isCertain?: boolean; moderation?: Moderation | undefined } = {}) {
    super(message);
    this.status = status;
    this.isCertain = isCertain;
    this.moderation = moderation;
  }
}

/** What to throw when the one call that costs money fails. */
export const paidFailure = (error: unknown): unknown => (error instanceof Trouble && error.isCertain ? new NotSent(error.message, { moderation: error.moderation }) : error);

/**
 * Answers that turn a request down before any work starts. A 408, a 409 or a 5xx isn't here, because it can
 * come after the provider took the job.
 */
export const REFUSALS: ReadonlySet<number> = new Set([400, 401, 402, 403, 404, 413, 422, 429]);
const TIMEOUT_MS = 30_000;
const MOST_BYTES = 100_000_000;
const MOST_WORDS = 200;

export function keyed({ label, baseUrl, secret, sign }: Service): Keyed {
  if (!isSafeBaseUrl(baseUrl)) throw new Error(`${label} has an address that ALM won't send a key to.`);

  const clean = (words: string): string => {
    let text = words;
    if (secret) for (const form of [secret, encodeURIComponent(secret), Buffer.from(secret).toString("base64")]) text = text.replaceAll(form, "…");
    return text.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, MOST_WORDS).replace(/[\s.]+$/, "");
  };

  async function ask(path: string, { method = "GET", json, signal, timeoutMs = TIMEOUT_MS, anyStatus = false }: Call = {}): Promise<{ status: number; bytes: Buffer; mime: string }> {
    signal?.throwIfAborted();
    if (!secret) throw new Trouble(`${label} has no API key yet.`, { isCertain: true });
    // A header can't hold anything else, and the error for it would have the key in it.
    if (!/^[\x21-\x7e]+$/.test(secret)) throw new Trouble(`The API key for ${label} isn't one. Paste it again.`, { isCertain: true });
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response | undefined;
    try {
      response = await fetch(baseUrl + path, {
        method,
        headers: { ...sign(secret), ...(json !== undefined && { "content-type": "application/json" }) },
        ...(json !== undefined && { body: JSON.stringify(json) }),
        // Following one could hand the key to somebody else.
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const bytes = await bytesOf(response);
      if (response.ok || anyStatus) return { status: response.status, bytes, mime: response.headers.get("content-type")?.split(";")[0]?.trim() ?? "" };
      throw refusal(response.status, bytes);
    } catch (error) {
      if (error instanceof Trouble) throw error;
      // The status alone says no, even when the rest of the answer got lost. Not to somebody who wants to read it first.
      if (response && !response.ok && !anyStatus) throw refusal(response.status);
      signal?.throwIfAborted();
      if (timeout.aborted) throw new Trouble(`${label} took too long to answer.`);
      if (!response && neverLeft(error)) throw new Trouble(`${label} can't be reached.`, { isCertain: true });
      throw new Trouble(`The connection to ${label} broke off.`);
    }
  }

  function refusal(status: number, body?: Buffer): Trouble {
    const isCertain = REFUSALS.has(status);
    if (status === 401) return new Trouble(`${label} doesn't accept this API key.`, { status, isCertain });
    const answer = body?.toString("utf8") ?? "";
    const words = clean(wordsOf(answer));
    // A key that isn't good, too many questions or an account without money is about nothing that was in it.
    const moderation = [400, 403, 422].includes(status) ? moderationFrom(parsed(answer)) : undefined;
    const said = isCertain ? `${label} refused this` : `${label} had a problem`;
    return new Trouble(words ? `${said}: ${words}.` : `${said} and answered ${status}.`, { status, isCertain, moderation });
  }

  async function answer(path: string, call?: Call): Promise<{ status: number; said: unknown }> {
    const { status, bytes } = await ask(path, call);
    const words = bytes.toString("utf8");
    try {
      return { status, said: JSON.parse(words) };
    } catch {
      if (status >= 300) return { status, said: words };
      throw new Trouble(`${label} answered with something ALM can't read.`);
    }
  }

  return { file: ask, clean, answer, json: async (path, call) => (await answer(path, call)).said };
}

/** Looks whether a key works, by asking for something free. */
export async function standingOf(label: string, ask: () => Promise<unknown>): Promise<Standing> {
  const standing = (state: Standing["state"], says: string): Standing => ({ state, says, until: null, checkedAt: new Date().toISOString() });
  try {
    await ask();
    return standing("ready", `${label} works.`);
  } catch (error) {
    if (!(error instanceof Trouble)) return standing("broken", `${label} can't be checked now.`);
    const isKey = error.status === 401 || error.status === 403 || (error.status === undefined && /API key/.test(error.message));
    return standing(isKey ? "signIn" : "broken", error.message);
  }
}

async function bytesOf(response: Response): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > MOST_BYTES) throw new Error("The answer is too big.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

/** The sentence in an error, wherever a provider puts it. */
function wordsOf(body: string): string {
  try {
    return find(JSON.parse(body));
  } catch {
    return "";
  }
  function find(said: unknown): string {
    if (typeof said === "string") return said;
    if (Array.isArray(said)) return find(said[0]);
    if (typeof said !== "object" || said === null) return "";
    const fields = new Map<string, unknown>(Object.entries(said));
    return find(fields.get("detail") ?? fields.get("message") ?? fields.get("msg") ?? fields.get("error"));
  }
}

/** Whether it failed at finding or opening the connection, before a word was sent. */
export function neverLeft(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  // One for each address it tried.
  const all: unknown[] = cause instanceof AggregateError ? cause.errors : [cause];
  return all.length > 0 && all.every((one) => {
    const { code, syscall } = (one ?? {}) as NodeJS.ErrnoException;
    return syscall === "connect" || syscall === "getaddrinfo" || code === "UND_ERR_CONNECT_TIMEOUT";
  });
}
