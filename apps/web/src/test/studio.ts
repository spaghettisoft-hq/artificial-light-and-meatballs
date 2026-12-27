import {
  type Author,
  type ChangeRequest,
  changeRequest,
  type Entity,
  type FieldConflict,
  type HistoryEntry,
  isKind,
  newId,
  parseEntity,
  type Recovery,
} from "../protocol";
import { PROVIDERS } from "../protocol/providers";
import { type Onboarding, type ProviderCap, type SecretsStatus, type Settings, type SettingsResponse, settings } from "../protocol/settings";
import { isDefault, type ToolEntry, type ToolsChoice, type ToolsOrder, type ToolsState } from "../protocol/tools";
import { same } from "../store/same";

type Fields = Record<string, unknown>;
type Applied = { contents: string; seq: number; label: string; author: Author; before: Map<string, Entity | null>; after: Map<string, Entity> };
type Upload = { sha256: string; name: string; mime: string; bytes: number; projectId: string | null; workspace: string; rights?: string; parts: Uint8Array[]; offset: number };

/**
 * docs/protocol.md in memory. For unit tests only, where a real server would be slow. It keeps the rules a client
 * can feel: revisions, conflicts, idempotent changes, revert, locked scenes and live events.
 */
export class FakeStudio {
  readonly entities = new Map<string, Entity>();
  readonly media = new Map<string, { mime: string; body: Uint8Array<ArrayBuffer> | string }>();
  /** What he said into the microphone, by memo. */
  readonly memos = new Map<string, Uint8Array<ArrayBuffer>>();
  readonly requests: string[] = [];
  /** What he set for every film, and what the worker said about the models. */
  settings: SettingsResponse = { settings: settings.parse({ onboarding: SKIPPED }), models: [], chatgpt: null, allowances: {} };
  /** The API keys it has. Only the director may ask which, and nobody gets one back. */
  readonly keys = new Map<string, string>();
  storage: SecretsStatus["storage"] = "keychain";
  /** What may be spent this month at whoever is paid by use. */
  caps: ProviderCap[] = [...PROVIDERS.values()].filter(({ billing }) => billing === "metered").map(({ id }) => ({ provider: id, unit: "usd", month: "2026-12", capHundredths: null, spentHundredths: 0, reservedHundredths: 0, remainingHundredths: 0 }));
  /** What works on its computer. Nothing is here yet, and nobody has chosen. */
  tools: ToolsState = { platform: "mac-arm64", decided: false, selection: { tts: "recommended", stt: "recommended" }, entries: TOOLS, wanted: [] };
  /** The release it runs. */
  revision = newId();
  seq = 0;
  /** How often it came back from a backup, and with which change each time. */
  epoch = 0;
  private readonly forks: { epoch: number; seq: number }[] = [];
  recovery: Recovery | null = null;
  /** Events older than this get a `reset`. */
  oldestEvent = 0;

  private readonly applied = new Map<string, Applied>();
  private readonly fieldRevs = new Map<string, number>();
  private readonly uploads = new Map<string, Upload>();
  /** Holds live events back, as a slow line to the studio does. Answers still come. */
  isSlow = false;
  /** Nothing gets through, as when he works offline. */
  isDown = false;
  /** Answers to changes are lost, though the studio took them. Live events still come. */
  isMute = false;
  private readonly streams = new Map<(change: string) => void, () => void>();
  private readonly events: { seq: number; text: string }[] = [];

  /** A stand-in for fetch. */
  fetch = (path: string, init?: RequestInit): Promise<Response> =>
    this.isDown ? Promise.reject(new TypeError("offline")) : this.handle(new Request(new URL(path, "http://studio.test"), init));

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const [, area = "", name = "", id = "", action = ""] = url.pathname.split("/");
    this.requests.push(`${request.method} ${url.pathname}`);
    if (area === "media") return this.serve(name);
    if (request.method !== "GET" && request.headers.get("X-ALM") !== "1") return refuse(403, "forbidden", "Writes need X-ALM.");
    const from = request.headers.get("X-ALM-Epoch");
    if (request.method === "POST" && from !== null && Number(from) !== this.epoch) return refuse(425, "other_epoch", "ALM came back from a backup.");
    const route = `${request.method} ${name}`;
    if (route === "GET recovery") return json({ epoch: this.epoch, recovery: this.recovery });
    if (route === "POST recovery") return this.acknowledge((await request.json()) as { epoch: number });
    if (route === "GET health") return json({ ok: true, revision: this.revision });
    if (route === "GET sync") return json(this.sync(url.searchParams));
    if (route === "GET settings") return json(this.settings);
    if (route === "PATCH settings") return this.set((await request.json()) as Partial<Settings>);
    if (name === "secrets") return this.secret(request, id);
    if (route === "GET providers" && id === "caps") return json({ caps: this.caps });
    if (route === "PUT providers" && action === "cap") return this.setCap(id, ((await request.json()) as { capHundredths: number | null }).capHundredths);
    if (route === "GET tools") return json(this.tools);
    if (route === "GET events") return this.follow(request);
    if (route === "GET entities" && action === "history") {
      const until = url.searchParams.get("until");
      const entries = this.history(id).filter(({ seq }) => until === null || seq <= Number(until));
      return entries.length > 0 || until !== null ? json(entries) : refuse(404, "not_found", "ALM doesn't have that.");
    }
    if (route === "PATCH uploads") return this.receive(id, request);
    if (name === "memos") return this.memo(id, request);
    if (request.method !== "POST") return refuse(404, "not_found", "There is nothing here.");
    const body: Fields = await request.json();
    const author = authorOf(request);
    if (route === "POST changes" && action === "revert") return this.revert(id, String(body.id), author);
    if (route === "POST changes") {
      const answer = this.apply(changeRequest.parse(body), author);
      if (this.isMute) throw new TypeError("The line went dead.");
      return answer;
    }
    if (route === "POST tools" && author.type !== "owner") return refuse(403, "forbidden", "Only the director does this, in ALM itself.");
    if (route === "POST tools" && id === "choice") return this.chooseTools(body as ToolsChoice);
    if (route === "POST tools" && id === "install") return this.installTools(body as ToolsOrder);
    if (route === "POST tools" && id === "cancel") return this.setTools({ wanted: this.tools.wanted.filter((each) => body.id !== undefined && each !== body.id) });
    if (route === "POST uploads") return this.startUpload(body);
    if (route === "POST jobs") return this.createJob(body);
    return refuse(404, "not_found", "There is nothing here.");
  }

  /** Writes without a conflict check. For seeding and for playing an agent in tests. */
  async write(change: Omit<ChangeRequest, "id"> & { id?: string }, author: Author = { type: "agent", name: "Crew" }): Promise<Response> {
    return this.apply({ id: newId(), ...change }, author);
  }

  /** Comes back from a backup that ends with this change. Whatever came after is gone, and nobody is connected. */
  restore(seq: number): void {
    const kept = [...this.applied].filter(([, change]) => change.seq <= seq);
    for (const each of [this.applied, this.entities, this.fieldRevs]) each.clear();
    for (const [id, change] of kept) this.keep(id, change);
    this.events.splice(0, this.events.length, ...this.events.filter((event) => event.seq <= seq));
    this.seq = seq;
    this.epoch += 1;
    // It only remembers coming back before if the backup is from after that.
    this.forks.splice(0, this.forks.length, ...this.forks.filter((fork) => fork.seq <= seq), { epoch: this.epoch, seq });
    this.recovery = { epoch: this.epoch, at: now(), backup: `studio-s${seq}.db`, backupAt: now(), salvaged: 0, quarantine: "/data/quarantine/1" };
    for (const close of [...this.streams.values()]) close();
  }

  /** Everything that ever made something, by what it made. The studio never does the same thing twice. */
  get made(): string[] {
    return [...this.applied.values()].flatMap(({ before, after }) => [...after.keys()].filter((id) => !before.get(id)));
  }

  private acknowledge({ epoch }: { epoch: number }): Response {
    if (this.recovery && this.recovery.epoch <= epoch) this.recovery = null;
    for (const send of [...this.streams.keys()]) send("event: settings\ndata: {}\n\n");
    return json({ epoch: this.epoch, recovery: this.recovery });
  }

  /** Everything as it was with this change. */
  private asOf(seq: number): Entity[] {
    const then = new Map<string, Entity>();
    for (const change of this.applied.values()) if (change.seq <= seq) for (const [id, entity] of change.after) then.set(id, entity);
    return [...then.values()];
  }

  private sync(query: URLSearchParams): { seq: number; epoch: number; recovery?: Recovery; entities: Entity[] } {
    const about = { epoch: this.epoch, ...(this.recovery && { recovery: this.recovery }) };
    const since = Number(query.get("since") ?? 0);
    const project = query.get("project");
    const wanted = (entity: Entity) => {
      if (project) return entity.projectId === project || entity.id === project;
      return entity.projectId === null || ["project", "asset", "approval", "note", "job"].includes(entity.kind);
    };
    if (query.has("base")) {
      const seq = this.forks.find(({ epoch }) => epoch > Number(query.get("base")))?.seq ?? this.seq;
      return { ...about, seq, entities: this.asOf(seq).filter((entity) => wanted(entity) && entity.kind !== "job" && entity.kind !== "approval") };
    }
    const changed = new Set<string>();
    for (const change of this.applied.values()) if (change.seq > since) for (const id of change.after.keys()) changed.add(id);
    const entities = [...this.entities.values()].filter(
      (entity) => wanted(entity) && (since > 0 ? changed.has(entity.id) : !entity.deleted),
    );
    return { ...about, seq: this.seq, entities };
  }

  /** Another device or the worker changed them. */
  set(change: Partial<Settings>, more: Partial<SettingsResponse> = {}): Response {
    if (change.roughVoices === "elevenlabs") return refuse(422, "invalid", "ElevenLabs needs a cap first.");
    this.settings = { ...this.settings, ...more, settings: { ...this.settings.settings, ...change } };
    for (const send of [...this.streams.keys()]) send("event: settings\ndata: {}\n\n");
    return json(this.settings);
  }

  private async secret(request: Request, slot: string): Promise<Response> {
    if (authorOf(request).type !== "owner") return refuse(403, "forbidden", "Only the director does this, in ALM itself.");
    if (request.method === "PUT") this.keys.set(slot, ((await request.json()) as { value: string }).value);
    if (request.method === "DELETE") this.keys.delete(slot);
    if (request.method !== "GET") this.set({});
    const slots = [...PROVIDERS.values()].flatMap(({ auth }) => auth.slot ?? []);
    return json({ storage: this.storage, connected: Object.fromEntries(slots.map((each) => [each, this.keys.has(each)])) } satisfies SecretsStatus);
  }

  /** Spending counts as well, for a test that wants some. */
  setCap(provider: string, capHundredths: number | null, spent: Partial<ProviderCap> = {}): Response {
    this.caps = this.caps.map((cap) => {
      if (cap.provider !== provider) return cap;
      const next = { ...cap, ...spent, capHundredths };
      return { ...next, remainingHundredths: Math.max(0, (capHundredths ?? 0) - next.spentHundredths - next.reservedHundredths) };
    });
    this.set({});
    return json(this.caps.find((cap) => cap.provider === provider));
  }

  /** The worker or another page changed something about the tools. An entry that is wanted waits, unless `entries` says more. */
  setTools(change: Partial<ToolsState>): Response {
    const { wanted } = { ...this.tools, ...change };
    const entries = (change.entries ?? this.tools.entries).map((entry): ToolEntry => {
      if (entry.installed) return entry;
      if (!wanted.includes(entry.id)) return entry.status === "error" ? entry : { ...entry, status: "idle" };
      return entry.status === "downloading" ? entry : { ...entry, status: "queued" };
    });
    this.tools = { ...this.tools, ...change, entries };
    for (const send of [...this.streams.keys()]) send("event: tools\ndata: {}\n\n");
    return json(this.tools);
  }

  private chooseTools(choice: ToolsChoice): Response {
    const both = "preset" in choice ? (choice.preset === "skip" ? "none" : "recommended") : undefined;
    const selection = both ? { tts: both, stt: both } : { ...this.tools.selection, ...choice };
    const isKnown = (kind: string, id: string) => ["recommended", "none"].includes(id) || this.tools.entries.some((entry) => entry.kind === kind && entry.id === id);
    if (!isKnown("tts", selection.tts) || !isKnown("stt", selection.stt)) return refuse(400, "unknown_tool", "This computer has nothing called that.");
    return this.setTools({ decided: true, selection });
  }

  private installTools(order: ToolsOrder): Response {
    const { entries, wanted } = this.tools;
    const ids = "ids" in order ? order.ids : entries.filter((entry) => isDefault(entry, order.includeDictation === true)).map(({ id }) => id);
    const all = ids.flatMap((id) => [...(entries.find((entry) => entry.id === id)?.requires ?? []), id]);
    return this.setTools({ wanted: [...new Set([...wanted, ...all])].filter((id) => !entries.some((entry) => entry.id === id && entry.installed)) });
  }

  private follow(request: Request): Response {
    const from = Number(request.headers.get("Last-Event-ID") ?? this.seq);
    const encoder = new TextEncoder();
    let stop: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const send = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            stop();
          }
        };
        send(": hello\n\n");
        const epoch = request.headers.get("X-ALM-Epoch");
        if (from < this.oldestEvent || from > this.seq || (epoch !== null && Number(epoch) !== this.epoch)) send("event: reset\ndata: {}\n\n");
        else for (const event of this.events) if (event.seq > from) send(event.text);
        const ping = setInterval(() => send("event: ping\ndata: {}\n\n"), 15_000);
        stop = () => {
          clearInterval(ping);
          this.streams.delete(send);
        };
        this.streams.set(send, () => {
          stop();
          controller.close();
        });
        request.signal.addEventListener("abort", () => {
          stop();
          try {
            controller.error(new Error("aborted"));
          } catch {
            // Already closed.
          }
        });
      },
      cancel: () => stop(),
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
  }

  private apply(change: ChangeRequest, author: Author): Response {
    const done = this.applied.get(change.id);
    const contents = JSON.stringify({ ...change, ops: change.ops.map((op) => ({ ...op, baseRev: 0 })) });
    if (done && done.contents !== contents) return refuse(422, "id_reused", "That change was already used for something else.");
    if (done) return json({ seq: done.seq, entities: [...done.after.values()] });

    const next = new Map<string, Entity>();
    const read = (id: string) => next.get(id) ?? this.entities.get(id);
    const looks = change.ops.filter((op) => op.op === "patch" && "seenAt" in op.patch);
    if (looks.some((op) => op.op !== "patch" || Object.keys(op.patch).length > 1) || (looks.length > 0 && looks.length < change.ops.length)) return refuse(422, "invalid", "A look goes alone.");
    const conflicts: FieldConflict[] = [];
    for (const op of change.ops) {
      const entity = read(op.id);
      if (op.op === "create") {
        if (entity) return refuse(422, "exists", "That already exists.");
        if ("seenAt" in op.data) return refuse(422, "invalid", "Nobody has seen it yet.");
        if (!isKind(op.kind)) return refuse(422, "kind", `ALM has no "${op.kind}".`);
        const made = this.stamp({ id: op.id, kind: op.kind, projectId: op.projectId, rev: 1, data: op.data, deleted: false }, author);
        if (!made) return refuse(422, "invalid", `This ${op.kind} is missing something.`);
        next.set(op.id, made);
        continue;
      }
      if (!entity) return refuse(422, "missing", "That is not here any more.");
      const locked = this.lockedScene(entity, read, op.op === "patch" ? op.patch : {});
      if (locked) return refuse(422, "approved", `"${locked}" is approved. Set it back to Revise to change it.`);
      if (entity.kind === "cut" && entity.data.status === "approved") return refuse(422, "approved", "This cut is approved, so it can't change. Make a new version.");
      if (op.op === "delete") {
        for (const [field, value] of Object.entries(entity.data)) {
          if (field !== "seenAt" && (this.fieldRevs.get(`${op.id}:${field}`) ?? 0) > op.baseRev) {
            conflicts.push({ id: op.id, field, base: null, theirs: value, yours: null });
          }
        }
        next.set(op.id, { ...entity, deleted: true, rev: entity.rev + 1, updatedBy: author, updatedAt: now() });
        continue;
      }
      if (entity.deleted) {
        conflicts.push({ id: op.id, field: "deleted", base: false, theirs: true, yours: false });
        continue;
      }
      const data: Fields = { ...entity.data };
      for (const [field, value] of Object.entries(op.patch)) {
        if (field !== "seenAt" && !same(data[field] ?? null, value) && (this.fieldRevs.get(`${op.id}:${field}`) ?? 0) > op.baseRev) {
          conflicts.push({ id: op.id, field, base: null, theirs: data[field] ?? null, yours: value });
        }
        if (value === null) delete data[field];
        else data[field] = value;
      }
      // A render shows the cut it was made from.
      const old: Fields = entity.data;
      if (entity.kind === "cut" && data.renderAssetId === old.renderAssetId && ["sections", "mix", "signs", "captions"].some((field) => !same(data[field], old[field]))) delete data.renderAssetId;
      const isLook = Object.keys(op.patch).join() === "seenAt";
      if (isLook && Date.parse(String(old.seenAt ?? "")) >= Date.parse(String(data.seenAt))) data.seenAt = old.seenAt;
      const stamped = this.stamp({ ...entity, data, rev: entity.rev + 1 }, author);
      // To look at a film is no work on it.
      const made = stamped && isLook ? ({ ...stamped, updatedAt: entity.updatedAt, updatedBy: entity.updatedBy } as Entity) : stamped;
      if (!made) return refuse(422, "invalid", "That value does not fit here.");
      next.set(op.id, made);
    }
    if (conflicts.length > 0) {
      const entities = conflicts.map(({ id }) => this.entities.get(id));
      return json({ conflicts, entities }, 409);
    }
    return this.commit(change.id, change.label, author, next, contents);
  }

  private revert(target: string, id: string, author: Author): Response {
    const done = this.applied.get(id);
    if (done) return json({ seq: done.seq, entities: [...done.after.values()] });
    const change = this.applied.get(target);
    if (!change) return refuse(422, "missing", "That change is not here.");
    const next = new Map<string, Entity>();
    for (const [each, after] of change.after) {
      const before = change.before.get(each) ?? null;
      const current = this.entities.get(each);
      if (!current) continue;
      const data: Fields = { ...current.data };
      const old: Fields = { ...before?.data };
      const written: Fields = { ...after.data };
      // What it made goes only as it made it. Somebody may have written in it since.
      const isAsMade = [...new Set([...Object.keys(data), ...Object.keys(written)])].every((field) => field === "seenAt" || same(data[field], written[field]));
      if (before === null && !current.deleted && !isAsMade) return json({ conflicts: [], entities: [current] }, 409);
      for (const field of new Set([...Object.keys(old), ...Object.keys(written)])) {
        if (before === null || same(old[field], written[field])) continue;
        if (!same(data[field], written[field])) return json({ conflicts: [], entities: [current] }, 409);
        if (old[field] === undefined) delete data[field];
        else data[field] = old[field];
      }
      const made = this.stamp({ ...current, data, deleted: before === null || before.deleted, rev: current.rev + 1 }, author);
      if (made) next.set(each, made);
    }
    return this.commit(id, `Undo ${change.label}`, author, next);
  }

  private commit(id: string, label: string, author: Author, next: Map<string, Entity>, contents = ""): Response {
    this.seq += 1;
    const before = new Map([...next.keys()].map((each) => [each, this.entities.get(each) ?? null]));
    this.keep(id, { contents, seq: this.seq, label, author, before, after: next });
    const entities = [...next.values()];
    const data = JSON.stringify({ seq: this.seq, changeId: id, label, author, entities });
    const text = `id: ${this.seq}\nevent: change\ndata: ${data}\n\n`;
    this.events.push({ seq: this.seq, text });
    if (!this.isSlow && !this.isDown) for (const send of [...this.streams.keys()]) send(text);
    return json({ seq: this.seq, entities });
  }

  private keep(id: string, change: Applied): void {
    for (const [each, entity] of change.after) {
      const old: Fields = { ...change.before.get(each)?.data };
      for (const [field, value] of Object.entries(entity.data)) {
        if (!same(old[field], value)) this.fieldRevs.set(`${each}:${field}`, entity.rev);
      }
      for (const field of Object.keys(old)) if (!(field in entity.data)) this.fieldRevs.set(`${each}:${field}`, entity.rev);
      this.entities.set(each, entity);
    }
    this.applied.set(id, change);
  }

  private lockedScene(entity: Entity, read: (id: string) => Entity | undefined, patch: Fields): string | null {
    const scene = entity.kind === "beat" ? read(entity.data.sceneId) : entity;
    if (scene?.kind !== "scene" || scene.data.status !== "approved") return null;
    const unlocking = entity === scene && Object.keys(patch).every((field) => field === "status" || field === "order");
    return unlocking && Object.keys(patch).length > 0 ? null : scene.data.title;
  }

  private stamp(entity: Omit<Entity, "updatedAt" | "updatedBy" | "data"> & { data: Fields }, author: Author): Entity | null {
    return parseEntity({ ...entity, updatedAt: now(), updatedBy: author });
  }

  private history(id: string): HistoryEntry[] {
    const entries: HistoryEntry[] = [];
    for (const [changeId, change] of this.applied) {
      const after = change.after.get(id);
      if (!after || change.contents.includes('"patch":{"seenAt"')) continue;
      const before = change.before.get(id);
      entries.unshift({
        seq: change.seq,
        changeId,
        label: change.label,
        author: change.author,
        at: after.updatedAt,
        before: before ? { ...before.data } : null,
        after: after.deleted ? null : { ...after.data },
      });
    }
    return entries;
  }

  private createJob(body: Fields): Response {
    const id = String(body.id);
    const input: Fields = { ...(body.input as Fields | undefined) };
    if (body.type === "voice" && !input.beatId && String(input.text).length > 2000) return refuse(422, "invalid", "That is too much to say at once.");
    if (body.type === "transcribe" && Number(input.to) * 2 > (this.memos.get(String(input.memoId))?.length ?? 0)) return refuse(422, "not_here_yet", "Send the sound first.");
    if (!this.entities.has(id)) {
      const data = { type: body.type, input: body.input ?? {}, status: "queued", attempt: 1 };
      const projectId = typeof body.projectId === "string" ? body.projectId : null;
      const job = this.stamp({ id, kind: "job", projectId, rev: 1, data, deleted: false }, { type: "system", name: "ALM" });
      if (!job) return refuse(422, "invalid", "That job is missing something.");
      this.commit(newId(), "Queue a job", { type: "system", name: "ALM" }, new Map([[id, job]]));
    }
    return json({ seq: this.seq, entities: [this.entities.get(id)] });
  }

  private async memo(id: string, request: Request): Promise<Response> {
    const known = this.memos.get(id);
    if (request.method === "GET") return known ? json({ offset: known.length }) : refuse(404, "not_found", "ALM doesn't have that.");
    const { length: offset } = known ?? { length: 0 };
    if (Number(request.headers.get("Upload-Offset")) !== offset) return json({ error: { code: "offset", message: "Wrong place." }, offset }, 409);
    const whole = new Uint8Array(await new Blob([known ?? new Uint8Array(), await request.arrayBuffer()]).arrayBuffer());
    this.memos.set(id, whole);
    return json({ offset: whole.length });
  }

  private startUpload(body: Fields): Response {
    const sha256 = String(body.sha256);
    for (const entity of this.entities.values()) {
      if (entity.kind === "asset" && entity.data.sha256 === sha256) return json({ assetId: entity.id });
    }
    const uploadId = newId();
    const projectId = typeof body.projectId === "string" ? body.projectId : null;
    if (projectId && (this.entities.get(projectId)?.deleted ?? true)) return refuse(422, "bad_reference", "That project isn't in ALM any more.");
    const { name, mime, bytes } = body;
    const upload = { sha256, name: String(name), mime: String(mime), bytes: Number(bytes), projectId, workspace: String(body.workspace), ...(typeof body.rights === "string" && { rights: body.rights }), parts: [], offset: 0 };
    this.uploads.set(uploadId, upload);
    return json({ uploadId, offset: 0 });
  }

  private async receive(id: string, request: Request): Promise<Response> {
    const upload = this.uploads.get(id);
    if (!upload) return refuse(404, "missing", "That upload is gone.");
    if (Number(request.headers.get("Upload-Offset")) !== upload.offset) return json({ offset: upload.offset });
    const part = new Uint8Array(await request.arrayBuffer());
    upload.parts.push(part);
    upload.offset += part.length;
    if (upload.offset < upload.bytes) return json({ offset: upload.offset });
    const assetId = this.addMedia(upload.name, upload.mime, new Uint8Array(await new Blob(upload.parts as BlobPart[]).arrayBuffer()), upload);
    return json({ assetId });
  }

  /** Stores bytes and the asset that describes them. */
  addMedia(
    name: string,
    mime: string,
    body: Uint8Array<ArrayBuffer> | string,
    info: { sha256: string; projectId: string | null; workspace?: string; rights?: string; width?: number; height?: number; id?: string; silentOnly?: boolean; madeFrom?: string[] },
  ): string {
    this.media.set(info.sha256, { mime, body });
    const id = info.id ?? newId();
    const media = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "document";
    const size = info.width && info.height ? { width: info.width, height: info.height } : {};
    const data = {
      ...size,
      sha256: info.sha256,
      name,
      mime,
      bytes: body.length,
      media,
      rights: info.rights ?? "unknown",
      origin: "upload",
      silentOnly: info.silentOnly ?? false,
      ...(info.madeFrom && { madeFrom: info.madeFrom }),
      workspace: info.workspace ?? "studio",
      tags: [],
      derived: media === "image" ? { poster: info.sha256 } : {},
    };
    const asset = this.stamp({ id, kind: "asset", projectId: info.projectId, rev: 1, data, deleted: false }, { type: "system", name: "ALM" });
    if (asset) this.commit(newId(), `Add ${name}`, { type: "system", name: "ALM" }, new Map([[id, asset]]));
    return id;
  }

  private serve(sha256: string): Response {
    const file = this.media.get(sha256);
    if (!file) return refuse(404, "missing", "That file is gone.");
    return new Response(file.body, { headers: { "Content-Type": file.mime, "Cache-Control": "public, max-age=31536000, immutable" } });
  }
}

/** Without it an empty studio would open on the first run in every test. One that is about it sets this to null. */
const SKIPPED: Onboarding = { version: 1, status: "skipped", at: "picture", projectId: "00000000-0000-7000-8000-000000000000", passed: [] };

const tool = (id: string, kind: ToolEntry["kind"], name: string, sizeBytes: number, license: string, more: Partial<ToolEntry> = {}): ToolEntry =>
  ({ id, kind, version: "1", name, description: `What ${name} does.`, recommended: false, requires: [], sizeBytes, license: { name: license, url: `https://example.com/${id}` }, custom: false, installed: false, status: "idle", ...more }) as ToolEntry;
const TOOLS: ToolEntry[] = [
  tool("ffmpeg", "tool", "FFmpeg", 57_000_000, "GPL-3.0-or-later", { recommended: true }),
  tool("kokoro-82m", "tts", "Kokoro", 333_000_000, "Apache-2.0", { recommended: true, requires: ["espeak-phonemizer"] }),
  tool("espeak-phonemizer", "phonemes", "eSpeak NG phonemizer", 1_400_000, "GPL-3.0-or-later"),
  tool("piper-onnx", "tts", "Piper", 77_000_000, "CC BY 4.0", { requires: ["espeak-phonemizer"], attribution: "Piper voice by the University of Edinburgh." }),
  tool("whisper-base", "stt", "Whisper, small", 82_000_000, "Apache-2.0", { recommended: true }),
  tool("parakeet-tdt-0.6b", "stt", "Parakeet", 669_000_000, "CC BY 4.0"),
  tool("my-ear", "stt", "My own ear", 0, "Unknown", { custom: true, license: { name: "Unknown" } }),
];

const now = () => new Date().toISOString();

const json = (body: unknown, status = 200) => Response.json(body, { status });

const refuse = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

function authorOf(request: Request): Author {
  const agent = request.headers.get("X-ALM-Agent");
  return agent ? { type: "agent", name: agent } : { type: "owner", name: "Director" };
}
