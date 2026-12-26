import { codeOf } from "./code";
import {
  type ApprovalDecision,
  type ApprovalRequest,
  type ChangeEvent,
  type ChangeRequest,
  changeEvent,
  changeResponse,
  conflictResponse,
  type Entity,
  type ExportProblem,
  errorResponse,
  exportProblems,
  type FieldConflict,
  type HistoryEntry,
  health,
  memoOffset,
  history,
  type JobInputs,
  type JobType,
  parseEntities,
  type QuoteRequest,
  type Recovery,
  recovered,
  syncResponse,
  type UploadRequest,
  uploadPart,
  uploadStart,
} from "../protocol";
import { type ProviderCap, providerCap, providerCaps, type SecretsStatus, secretsStatus, type Settings, type SettingsResponse, settingsResponse } from "../protocol/settings";
import { type AskAnswer, type AskEvent, askEvent, type SpliceySaid, spliceySaid } from "../protocol/splicey";
import { type ToolsChoice, type ToolsOrder, type ToolsState, toolsState } from "../protocol/tools";
import { readEvents } from "./event-stream";

export type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

/** What happened to a write. Only `retry` means "send it again". */
export type SendResult =
  | { kind: "accepted"; entities: Entity[] }
  | { kind: "conflict"; fields: FieldConflict[]; entities: Entity[] }
  | { kind: "refused"; message: string }
  /** This ID already belongs to different contents. Send it under a new one. */
  | { kind: "reused" }
  | { kind: "retry" };

export type EventHandlers = {
  onChange: (event: ChangeEvent, entities: Entity[]) => void;
  onReset: () => Promise<void>;
  /** The line is open, or the settings changed. That word isn’t repeated later, so each new line counts as one. */
  onSettings: () => void;
  /** The line is open, or something changed about the tools on the studio's computer. That isn’t repeated either. */
  onTools: () => void;
  /** Splicey goes on talking. */
  onSaid: (said: SpliceySaid) => void;
  /** He asks this page, or another one, to do something. */
  onAsk: (ask: AskEvent) => void;
};

/** An answer can get lost, as when a laptop changes networks. Nothing small takes this long. */
const PATIENCE_MS = 20_000;
const PART_BYTES = 8 * 1024 * 1024;
const FIRST_PART_BYTES = 1024 * 1024;
/** The server pings every 15 seconds. Two missed pings mean the line is dead. */
const SILENCE_MS = 40_000;

export type UploadOptions = { signal?: AbortSignal; onProgress?: (fraction: number) => void; /** The studio doesn’t have these bytes. The first of them wait until this is done. */ onMissing?: () => Promise<void> };

/** The studio gives this many entries of a history at a time. */
const HISTORY_PAGE = 500;

export type Synced = { seq: number; epoch: number; recovery: Recovery | null; entities: Entity[] };

/** The HTTP half of docs/protocol.md. */
export class Api {
  /**
   * How often the studio had come back from a backup when this device's copies were read. Every write says it. After
   * another recovery the studio takes none, until this device has looked at what is different.
   */
  epoch: number | undefined;

  constructor(
    private readonly fetch: Fetch = (path, init) => globalThis.fetch(path, init),
    private readonly patienceMs = PATIENCE_MS,
  ) {}

  /** `keepalive` lets a small change finish while the page goes away. */
  send(change: ChangeRequest, options: Pick<RequestInit, "keepalive"> = {}): Promise<SendResult> {
    return this.write("/api/changes", change, options);
  }

  revert(changeId: string, id: string): Promise<SendResult> {
    return this.write(`/api/changes/${changeId}/revert`, { id });
  }

  sync(scope: { project: string } | "studio", since?: number): Promise<Synced> {
    return this.read(scope, since === undefined ? {} : { since: String(since) });
  }

  /** Everything he could have edited, as the first recovery after this epoch left it, deleted things too. */
  base(scope: { project: string } | "studio", epoch: number): Promise<Synced> {
    return this.read(scope, { base: String(epoch) });
  }

  private async read(scope: { project: string } | "studio", more: Record<string, string>): Promise<Synced> {
    const query = new URLSearchParams({ ...(scope === "studio" ? { scope } : { scope: "project", project: scope.project }), ...more });
    const { seq, epoch, recovery, entities } = syncResponse.parse(await this.json(`/api/sync?${query}`));
    return { seq, epoch, recovery: recovery ?? null, entities: parseEntities(entities) };
  }

  /** The last recovery that the director hasn't acknowledged. */
  async recovery(): Promise<Recovery | null> {
    return recovered.parse(await this.json("/api/recovery", undefined, this.soon())).recovery;
  }

  /** He has seen it, so spending can be approved again. Answers with a later one, if there is. */
  async acknowledge(epoch: number): Promise<Recovery | null> {
    return recovered.parse(await this.json("/api/recovery/acknowledge", { epoch }, this.soon())).recovery;
  }

  /** The release the studio runs. Throws unless it answers. */
  async health(): Promise<string> {
    return health.parse(await this.json("/api/health", undefined, this.soon())).revision;
  }

  async settings(): Promise<SettingsResponse> {
    return settingsResponse.parse(await this.json("/api/settings", undefined, this.soon()));
  }

  /** Answers with all of them. */
  async changeSettings(change: Partial<Settings>): Promise<SettingsResponse> {
    return settingsResponse.parse(await this.json("/api/settings", change, this.soon(), "PATCH"));
  }

  /** Which providers have an API key. Never the keys. */
  async secrets(): Promise<SecretsStatus> {
    return secretsStatus.parse(await this.json("/api/secrets", undefined, this.soon()));
  }

  /** The system may ask the director to unlock their keychain first, so this one has no limit. */
  async putSecret(slot: string, value: string): Promise<SecretsStatus> {
    return secretsStatus.parse(await this.json(`/api/secrets/${encodeURIComponent(slot)}`, { value }, undefined, "PUT"));
  }

  async removeSecret(slot: string): Promise<SecretsStatus> {
    return secretsStatus.parse(await this.json(`/api/secrets/${encodeURIComponent(slot)}`, {}, undefined, "DELETE"));
  }

  /** What each provider that is paid by use may spend this month, and has. */
  async caps(): Promise<ProviderCap[]> {
    return providerCaps.parse(await this.json("/api/providers/caps", undefined, this.soon())).caps;
  }

  /** `null` takes it away. */
  async setCap(provider: string, capHundredths: number | null): Promise<ProviderCap> {
    return providerCap.parse(await this.json(`/api/providers/${encodeURIComponent(provider)}/cap`, { capHundredths }, this.soon(), "PUT"));
  }

  /** The programs and models on the studio's computer. */
  async tools(): Promise<ToolsState> {
    return toolsState.parse(await this.json("/api/tools", undefined, this.soon()));
  }

  /** Each of these answers with all of them. */

  async chooseTools(choice: ToolsChoice): Promise<ToolsState> {
    return toolsState.parse(await this.json("/api/tools/choice", choice, this.soon()));
  }

  async installTools(order: ToolsOrder): Promise<ToolsState> {
    return toolsState.parse(await this.json("/api/tools/install", order, this.soon()));
  }

  /** One, or all of them. */
  async cancelTools(id?: string): Promise<ToolsState> {
    return toolsState.parse(await this.json("/api/tools/cancel", id === undefined ? {} : { id }, this.soon()));
  }

  /** Whether a page opened now would run other code than this one. */
  async hasNewCode(): Promise<boolean> {
    const mine = codeOf();
    if (!mine) return false;
    const response = await this.fetch("/", { cache: "no-store", signal: this.soon() });
    if (!response.ok) throw new TypeError("The studio has no page right now.");
    return codeOf(new DOMParser().parseFromString(await response.text(), "text/html")) !== mine;
  }

  /** Follows live changes from `cursor`. Resolves when the line closes. */
  async events(cursor: number, handlers: EventHandlers, signal: AbortSignal): Promise<void> {
    const silence = new AbortController();
    let timer = setTimeout(() => silence.abort(), SILENCE_MS);
    try {
      const response = await this.fetch("/api/events", {
        headers: { Accept: "text/event-stream", "Last-Event-ID": String(cursor), ...this.from() },
        signal: AbortSignal.any([signal, silence.signal]),
        cache: "no-store",
      });
      if (!response.ok || !response.body) return;
      handlers.onSettings();
      handlers.onTools();
      for await (const { event, data } of readEvents(response.body)) {
        clearTimeout(timer);
        timer = setTimeout(() => silence.abort(), SILENCE_MS);
        if (event === "reset") await handlers.onReset();
        if (event === "settings") handlers.onSettings();
        if (event === "tools") handlers.onTools();
        if (event === "said") {
          const said = spliceySaid.safeParse(JSON.parse(data));
          if (said.success) handlers.onSaid(said.data);
        }
        if (event === "ask") {
          const ask = askEvent.safeParse(JSON.parse(data));
          if (ask.success) handlers.onAsk(ask.data);
        }
        if (event !== "change") continue;
        const change = changeEvent.safeParse(JSON.parse(data));
        if (change.success) handlers.onChange(change.data, parseEntities(change.data.entities));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * What happened to one entity, newest first, as much as fits on a page. Nothing did to one the
   * studio has never heard of. It throws when the studio can't be asked.
   */
  async history(entityId: string, until?: number): Promise<HistoryEntry[]> {
    const path = `/api/entities/${entityId}/history${until === undefined ? "" : `?until=${until}`}`;
    const entries = await this.json(path, undefined, this.soon()).catch((error: unknown) => {
      if (error instanceof RequestError && error.status === 404) return [];
      throw error;
    });
    return history.parse(entries);
  }

  /** The change that made one revision of an entity. Every change makes one, so they are counted from the first. */
  async revision(entityId: string, rev: number): Promise<HistoryEntry | undefined> {
    const entries: HistoryEntry[] = [];
    for (let until: number | undefined; ; ) {
      const page = await this.history(entityId, until);
      entries.push(...page);
      const oldest = page.at(-1);
      if (!oldest || page.length < HISTORY_PAGE) return entries.at(-rev);
      until = oldest.seq - 1;
    }
  }

  /** Answers with the job. Go through `store.startJob`, which keeps it. */
  createJob<T extends JobType>(job: { id: string; type: T; projectId: string | null; input: JobInputs[T] }): Promise<Entity[]> {
    return this.changed("/api/jobs", job);
  }

  /** Answers with the jobs it stopped. Go through `store.stopRun`. */
  stopRun(run: string): Promise<Entity[]> {
    return this.changed(`/api/runs/${run}/stop`, {});
  }

  /** Stops one job. What it did until then stays. Go through `store.stopJob`. */
  async cancelJob(id: string): Promise<Entity[]> {
    return parseEntities([await this.json(`/api/jobs/${id}/cancel`, {})]);
  }

  /** Takes back all that a turn of Splicey's changed, or nothing. `changeIds` are what the page did for him. Go through `store.undoJob`. */
  undoJob(id: string, undo: { id: string; changeIds: readonly string[] }): Promise<SendResult> {
    return this.write(`/api/jobs/${id}/undo`, undo);
  }

  /** Says that this page does what Splicey asks for. It throws when it is too late, and then nothing may be done. */
  async takeAsk(id: string, page: string): Promise<void> {
    await this.json(`/api/asks/${id}/take`, { page }, this.soon());
  }

  async answerAsk(id: string, answer: { page: string; answer: AskAnswer; words: string }): Promise<void> {
    await this.json(`/api/asks/${id}/answer`, answer, this.soon());
  }

  /** What stands in the way of an export, in sentences he can read. Nothing means it may start. */
  async checkExport(cutId: string, audience: "private" | "public"): Promise<ExportProblem[]> {
    return exportProblems.parse(await this.json("/api/exports/check", { cutId, audience })).problems;
  }

  /** The calls about money. Each answers with what it changed, and repeating one is harmless. */

  quote(request: QuoteRequest): Promise<Entity[]> {
    return this.changed("/api/quotes", request);
  }

  askApproval(request: ApprovalRequest): Promise<Entity[]> {
    return this.changed("/api/approvals", request);
  }

  decideApproval(id: string, decision: ApprovalDecision): Promise<Entity[]> {
    return this.changed(`/api/approvals/${id}/decide`, decision);
  }

  /** Starts a fresh quote's takes with what an approval has left. */
  addToApproval(id: string, quoteId: string): Promise<Entity[]> {
    return this.changed(`/api/approvals/${id}/jobs`, { quoteId });
  }

  settleJob(id: string, chargedCenticredits: number): Promise<Entity[]> {
    return this.changed(`/api/jobs/${id}/settle`, { chargedCenticredits });
  }

  resumeProvider(provider: string): Promise<Entity[]> {
    return this.changed(`/api/providers/${encodeURIComponent(provider)}/resume`, {});
  }

  /** Gives a project an asset of its own for bytes that the studio already has. */
  async adopt(request: UploadRequest): Promise<string> {
    const start = uploadStart.parse(await this.json("/api/uploads", request));
    if (!("assetId" in start)) throw new RequestError(404, "The studio doesn’t have that file any more.");
    return start.assetId;
  }

  /** Uploads in parts and picks up where an interrupted upload stopped. Returns the asset ID. */
  async upload(file: Blob, request: Omit<UploadRequest, "bytes">, { signal, onProgress, onMissing }: UploadOptions = {}): Promise<string> {
    const start = uploadStart.parse(await this.json("/api/uploads", { ...request, bytes: file.size }));
    if ("assetId" in start) return start.assetId;
    await onMissing?.();
    let offset = start.offset;
    let size = FIRST_PART_BYTES;
    for (;;) {
      signal?.throwIfAborted();
      onProgress?.(offset / file.size);
      const began = performance.now();
      const response = await this.fetch(`/api/uploads/${start.uploadId}`, {
        method: "PATCH",
        headers: { "X-ALM": "1", "Upload-Offset": String(offset), "Content-Type": "application/octet-stream" },
        body: file.slice(offset, offset + size),
        ...(signal && { signal }),
      });
      // 409 means the server already has a different amount. It says how much, and that is where to go on.
      if (!response.ok && response.status !== 409) throw new RequestError(response.status, await readMessage(response));
      const part = uploadPart.parse(await response.json().catch(() => ({})));
      if (part.assetId) return part.assetId;
      offset = part.offset ?? Math.min(file.size, offset + size);
      // Small parts at first, so progress moves on a slow line. Larger ones when they take no time.
      if (performance.now() - began < 400) size = Math.min(PART_BYTES, size * 2);
    }
  }

  /** How much of a memo the studio has, in bytes. */
  async memoLength(id: string): Promise<number> {
    const response = await this.fetch(`/api/memos/${id}`, { cache: "no-store", signal: this.soon() });
    if (response.status === 404) return 0;
    if (!response.ok) throw new RequestError(response.status, await readMessage(response));
    return memoOffset.parse(await response.json()).offset;
  }

  /** Adds to what he is saying. Answers with how much the studio has now, also when this part didn't fit there. */
  async sendMemo(id: string, offset: number, sound: ArrayBuffer): Promise<number> {
    const headers = { "X-ALM": "1", "Upload-Offset": String(offset), "Content-Type": "application/octet-stream" };
    const response = await this.fetch(`/api/memos/${id}`, { method: "PATCH", headers, body: sound, signal: this.soon() });
    if (!response.ok && response.status !== 409) throw new RequestError(response.status, await readMessage(response));
    return memoOffset.parse(await response.json()).offset;
  }

  private async write(path: string, body: unknown, options: RequestInit = {}): Promise<SendResult> {
    let response: Response;
    try {
      // With no answer it goes again under the same id. A change that did arrive is only answered again.
      response = await this.fetch(path, { ...post(body, this.from()), signal: this.soon(), ...options });
    } catch {
      return { kind: "retry" };
    }
    try {
      if (response.ok) {
        const { entities } = changeResponse.parse(await response.json());
        return { kind: "accepted", entities: parseEntities(entities) };
      }
      if (response.status === 409) {
        const { conflicts, entities } = conflictResponse.parse(await response.json());
        return { kind: "conflict", fields: conflicts, entities: parseEntities(entities) };
      }
    } catch {
      // A reply cut off halfway says nothing about the change. Its ID makes a resend safe.
      return { kind: "retry" };
    }
    const mayPass = response.status >= 500 || [401, 403, 408, 425, 429].includes(response.status);
    if (mayPass) return { kind: "retry" };
    const { code, message } = await readError(response);
    return code === "id_reused" ? { kind: "reused" } : { kind: "refused", message };
  }

  private async changed(path: string, body: object): Promise<Entity[]> {
    return parseEntities(changeResponse.parse(await this.json(path, body)).entities);
  }

  private from = (): Record<string, string> => (this.epoch === undefined ? {} : { "X-ALM-Epoch": String(this.epoch) });

  private soon = (): AbortSignal => AbortSignal.timeout(this.patienceMs);

  private async json(path: string, body?: unknown, signal?: AbortSignal, method = "POST"): Promise<unknown> {
    const response = await this.fetch(path, { ...(body === undefined ? { cache: "no-store" } : { ...post(body, this.from()), method }), ...(signal && { signal }) });
    if (!response.ok) {
      const { code, message } = await readError(response);
      throw new RequestError(response.status, message, code);
    }
    return response.status === 204 ? null : response.json();
  }
}

export class RequestError extends Error {
  override name = "RequestError";
  constructor(
    readonly status: number,
    message: string,
    /** The studio's own word for what is wrong, for somebody who can do something about it. */
    readonly code?: string,
  ) {
    super(message);
  }
}

const post = (body: unknown, more: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", "X-ALM": "1", ...more },
  body: JSON.stringify(body),
});

async function readError(response: Response): Promise<{ code: string; message: string }> {
  const parsed = errorResponse.safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data.error : { code: "", message: "The studio could not do that. Try it again." };
}

const readMessage = async (response: Response) => (await readError(response)).message;
