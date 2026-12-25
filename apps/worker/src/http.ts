import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { errorResponse } from "../../web/src/protocol/index.ts";
import type { FindSession } from "./session.ts";

/** The API said no. `message` is a plain sentence it wrote for people. */
export class Refused extends Error {
  override name = "Refused";
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, code: string, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** The API can't be reached, is starting, or has started again and doesn't know this worker yet. */
export class Away extends Error {
  override name = "Away";
}

export type Call = {
  method?: "GET" | "POST" | "PATCH" | "PUT";
  json?: unknown;
  body?: Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
  signal?: AbortSignal | undefined;
  /** Runs before every try, and stops it by throwing. For a write that must not outlive its job. */
  confirm?: (() => Promise<void>) | undefined;
  /** Give up on one attempt after this long. */
  timeoutMs?: number;
  /** Keep trying for this long while the API is away. 0 tries once. */
  patienceMs?: number;
};

/** What ties a call to the job that makes it. A `JobContext` fits. */
export type Hold = Pick<Call, "signal" | "confirm">;

const FIRST_WAIT_MS = 250;
const LONGEST_WAIT_MS = 15_000;
/** Long enough for the API to deploy and come back. */
const PATIENCE_MS = 180_000;

/** Twice as long each time, with some chance in it so workers don't knock together. */
export function backoff(attempt: number, random = Math.random()): number {
  return Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** attempt) * (0.5 + random / 2);
}

/** Every call to the API can be sent twice safely, so every call may be tried again. */
export class Http {
  private readonly session: FindSession;
  private readonly name: string;
  /** The job these calls are made for, when it may do more than an agent. */
  private readonly lease: string | undefined;

  constructor(session: FindSession, name: string, lease?: string) {
    this.session = session;
    this.name = name;
    this.lease = lease;
  }

  /** The same API, with changes signed by somebody else, such as the writers. */
  signedBy(name: string, lease?: string): Http {
    return new Http(this.session, name, lease);
  }

  async json<S extends z.ZodMiniType>(schema: S, path: string, call: Call = {}): Promise<z.infer<S>> {
    return schema.parse(await this.read(path, call, (response): Promise<unknown> => response.json()));
  }

  /** For an answer whose body doesn't matter, or is read as a stream. */
  send(path: string, call: Call = {}): Promise<Response> {
    return this.read(path, call, async (response) => response);
  }

  /**
   * What `take` makes of a successful response, or `Refused`, or `Away` when patience runs out. An
   * answer that is cut off halfway is no answer, so it is asked for again.
   */
  async read<T>(path: string, call: Call, take: (response: Response) => Promise<T>): Promise<T> {
    const until = performance.now() + (call.patienceMs ?? PATIENCE_MS);
    for (let attempt = 0; ; attempt++) {
      call.signal?.throwIfAborted();
      await call.confirm?.();
      try {
        return await this.once(path, call, take);
      } catch (error) {
        call.signal?.throwIfAborted();
        if (!(error instanceof Away)) throw error;
        const wait = backoff(attempt);
        if (performance.now() + wait > until) throw error;
        await sleep(wait, undefined, call.signal ? { signal: call.signal } : {});
      }
    }
  }

  /**
   * One try at one request, with whatever answer it gets. `Away` means that ALM did nothing with it: there
   * is no session, or ALM didn't take it. That says nothing about a job, so nobody may stop one over it.
   */
  async fetch(path: string, headers: Record<string, string>, init: Omit<RequestInit, "headers">): Promise<Response> {
    const { origin, agent } = await this.session().catch((cause: unknown) => {
      throw new Away("ALM isn't running.", { cause });
    });
    const response = await fetch(origin + path, { ...init, headers: { ...(agent && { authorization: `Bearer ${agent}` }), ...headers } });
    if (response.status !== 401) return response;
    await response.body?.cancel();
    throw new Away("ALM has started again, and this worker isn't let in yet.");
  }

  private async once<T>(
    path: string,
    { method = "GET", json, body, headers, signal, timeoutMs = 60_000 }: Call,
    take: (response: Response) => Promise<T>,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      const all = {
        "x-alm": "1",
        "x-alm-agent": this.name,
        ...(this.lease && { "x-alm-lease": this.lease }),
        ...(json !== undefined && { "content-type": "application/json" }),
        ...headers,
      };
      response = await this.fetch(path, all, {
        method,
        ...(json !== undefined ? { body: JSON.stringify(json) } : body && { body }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.ok) return await take(response);
    } catch (error) {
      // It all arrived and isn't JSON, so asking again won't help.
      if (error instanceof SyntaxError || error instanceof Away) throw error;
      throw new Away("ALM can't be reached.", { cause: error });
    }
    const said: unknown = await response.json().catch(() => undefined);
    if (response.status >= 500 || response.status === 429) throw new Away(`ALM answered ${response.status}.`);
    const { code, message } = errorResponse.safeParse(said).data?.error ?? { code: "refused", message: `ALM answered ${response.status}.` };
    throw new Refused(response.status, code, message, said);
  }
}
