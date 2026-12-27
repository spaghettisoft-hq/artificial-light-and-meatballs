import {
  changeResponse, type DataOf, type Entity, type EntityOf, history, type HistoryEntry, type Kind, type Op, parseEntities, parseEntity, type PatchOf, syncResponse,
} from "../../web/src/protocol/index.ts";
import { type Hold, type Http, Refused } from "./http.ts";
import { heldTo } from "./providers/local.ts";

/** A change that can be sent: what to patch, and the version the decision was made on. */
export function patchOf<K extends Kind>(entity: EntityOf<K>, patch: PatchOf<K>): Op {
  return { op: "patch", id: entity.id, baseRev: entity.rev, patch };
}

const saysWords = ({ data }: EntityOf<"job">): boolean =>
  data.result !== undefined && (data.type === "voice" || (data.type === "generate" && "beatId" in data.input));

/** The most the API says about one entity at a time. */
const HISTORY_PAGE = 500;

/**
 * What the API holds, kept by scope and topped up with only what changed. Jobs share it, so fifty
 * uploads don't each read the whole studio.
 */
export class Library {
  private readonly http: Http;
  private readonly keepsAll: boolean;
  private readonly entities = new Map<string, Entity>();
  private readonly seen = new Map<string, number>();
  private readonly reading = new Map<string, Promise<void>>();
  /** How often the API had come back from a backup, when it was last read. */
  private epoch: number | undefined;
  /** Goes up whenever everything here was thrown away. */
  private life = 0;

  /** With `keepsAll` it knows the notes and every job as well. */
  constructor(http: Http, keepsAll = false) {
    this.http = http;
    this.keepsAll = keepsAll;
  }

  /** For changes that somebody else signs. It reads for itself. */
  signedBy(name: string, lease?: string): Library {
    return new Library(this.http.signedBy(name, lease));
  }

  /** The newest version of one entity, or undefined when it is gone or in another project. */
  async find<K extends Kind>(kind: K, id: string, projectId: string | null, signal?: AbortSignal): Promise<EntityOf<K> | undefined> {
    await this.refresh(kind === "asset" ? null : projectId, signal);
    const found = this.entities.get(id);
    if (!found || found.kind !== kind || found.deleted) return undefined;
    // Files are the exception: their own project is a fact about them, not where to look.
    if (kind !== "asset" && found.projectId !== projectId) return undefined;
    // `kind` was compared, which is the pairing the union describes.
    return found as EntityOf<K>;
  }

  /**
   * Everything a file was made from, however far back, and every blocked file with the same bytes as any of it. One that was deleted since
   * is there too, because it is still in what was made from it. A scene or a cut has rules of its own and isn't.
   */
  async behind({ id, data }: EntityOf<"asset">, projectId: string | null, signal?: AbortSignal): Promise<DataOf<"asset">[]> {
    if (projectId) await this.refresh(projectId, signal);
    const found = new Map<string, DataOf<"asset"> | undefined>([[id, data]]);
    const next = [...(data.madeFrom ?? [])];
    for (let one = next.pop(); one !== undefined; one = next.pop()) {
      if (found.has(one)) continue;
      const file = await this.lastFile(one, signal);
      found.set(one, file);
      next.push(...(file?.madeFrom ?? []));
    }
    const bytes = new Set([...found.values()].map((file) => file?.sha256));
    for (const one of this.entities.values()) {
      if (one.kind === "asset" && one.data.rights === "blocked" && bytes.has(one.data.sha256)) found.set(one.id, one.data);
    }
    found.delete(id);
    return [...found.values()].filter((file) => file !== undefined);
  }

  /** What a file last was, also when it was deleted before anything here was read. Nothing for whatever isn't a file. */
  private async lastFile(id: string, signal?: AbortSignal): Promise<DataOf<"asset"> | undefined> {
    const known = this.entities.get(id);
    if (known) return known.kind === "asset" ? known.data : undefined;
    const [last] = await this.historyPage(id, signal).catch((error: unknown) => {
      if (error instanceof Refused && error.status === 404) return [];
      throw error;
    });
    if (!last) return undefined;
    const { after, before, at, author } = last;
    const read = parseEntity({ id, kind: "asset", projectId: null, rev: 0, data: after ?? before, deleted: true, updatedAt: at, updatedBy: author });
    return read?.kind === "asset" ? read.data : undefined;
  }

  /**
   * Everything a film of this project can use, the studio's shared things too. A film of the `private` workspace is empty
   * for a job that may ask somebody outside, such as one about a kit or a person that looks through the films they are in.
   */
  async project(projectId: string, signal?: AbortSignal): Promise<Entity[]> {
    await this.refreshAll([null, projectId], signal);
    const film = this.entities.get(projectId);
    if (film?.kind === "project" && film.data.workspace === "private" && !heldTo()) return this.studio(signal);
    return [...this.entities.values()].filter((one) => !one.deleted && (one.projectId === null || one.projectId === projectId));
  }

  /** What belongs to the whole studio, such as its products and its cast. */
  async studio(signal?: AbortSignal): Promise<Entity[]> {
    await this.refresh(null, signal);
    return [...this.entities.values()].filter((one) => !one.deleted && one.projectId === null);
  }

  /** Everything in the studio and in these films. */
  async everything(projectIds: Iterable<string>, signal?: AbortSignal): Promise<Entity[]> {
    await this.refreshAll([null, ...projectIds], signal);
    return [...this.entities.values()].filter((one) => !one.deleted);
  }

  /** What is known of an entity right now, without asking. */
  known(id: string): Entity | undefined {
    const one = this.entities.get(id);
    return one?.deleted ? undefined : one;
  }

  /** Everything the API changed after `seq` in the studio or in one project, deleted things and finished jobs too. */
  async changedSince(seq: number, signal?: AbortSignal, projectId: string | null = null): Promise<Entity[]> {
    const { entities } = await this.http.json(syncResponse, `/api/sync?${scopeOf(projectId)}&since=${seq}`, { signal });
    return parseEntities(entities);
  }

  /** What happened to one entity up to a change, newest first. It is all there, however long. */
  async history(id: string, signal?: AbortSignal, until?: number): Promise<HistoryEntry[]> {
    const entries: HistoryEntry[] = [];
    for (let before = until; ; ) {
      const page = await this.historyPage(id, signal, before);
      entries.push(...page);
      const oldest = page.at(-1);
      if (!oldest || page.length < HISTORY_PAGE) return entries;
      before = oldest.seq - 1;
    }
  }

  /** The newest change to one entity up to `seq`, or undefined when it wasn't there yet. */
  async historyAt(id: string, seq: number, signal?: AbortSignal): Promise<HistoryEntry | undefined> {
    return (await this.historyPage(id, signal, seq))[0];
  }

  private historyPage(id: string, signal?: AbortSignal, until?: number): Promise<HistoryEntry[]> {
    return this.http.json(history, `/api/entities/${id}/history${until === undefined ? "" : `?until=${until}`}`, { signal });
  }

  /** Sends one change. The same id and contents again change nothing. A job writes through `ctx.writes`. */
  async change(id: string, label: string, ops: Op[], hold: Hold = {}): Promise<Entity[]> {
    const call = { ...hold, method: "POST" as const, json: { id, label, ops } };
    const { entities } = await this.http.json(changeResponse, "/api/changes", call);
    return this.keep(entities);
  }

  private async refreshAll(projectIds: readonly (string | null)[], signal?: AbortSignal): Promise<void> {
    // When one read finds that the API went back, what another one brought just before that is gone too.
    for (let life: number | undefined; life !== this.life; ) {
      life = this.life;
      await Promise.all(projectIds.map((id) => this.refresh(id, signal)));
    }
  }

  private async refresh(projectId: string | null, signal?: AbortSignal): Promise<void> {
    const scope = scopeOf(projectId);
    // A read that began before this call may miss what this caller needs, so wait and read again.
    while (this.reading.has(scope)) await this.reading.get(scope)?.catch(() => undefined);
    const reading = this.read(scope, signal).finally(() => this.reading.delete(scope));
    this.reading.set(scope, reading);
    await reading;
  }

  private async read(scope: string, signal?: AbortSignal): Promise<void> {
    const { life } = this;
    const since = this.seen.get(scope) ?? 0;
    const sync = await this.http.json(syncResponse, `/api/sync?${scope}${since ? `&since=${since}` : ""}`, { signal });
    // Another read found that out while this one was on its way, so this answer is about what was thrown away.
    if (life !== this.life) return this.read(scope, signal);
    const isOtherEpoch = this.epoch !== undefined && sync.epoch !== this.epoch;
    this.epoch = sync.epoch;
    if (isOtherEpoch || sync.seq < since) {
      // The database went back in time, such as after a restore. Nothing we hold can be trusted, also when there are
      // as many changes again by now.
      this.entities.clear();
      this.seen.clear();
      this.life += 1;
      return this.read(scope, signal);
    }
    this.keep(sync.entities);
    this.seen.set(scope, sync.seq);
  }

  private keep(values: readonly unknown[]): Entity[] {
    const entities = parseEntities(values);
    for (const entity of entities) {
      // A finished voice, scratch or paid, says which words its sound is, and the film needs to know. A
      // drawing says whether it is worth waiting for.
      if (!this.keepsAll && (entity.kind === "note" || (entity.kind === "job" && !saysWords(entity) && entity.data.type !== "draw"))) continue;
      if ((this.entities.get(entity.id)?.rev ?? 0) <= entity.rev) this.entities.set(entity.id, entity);
    }
    return entities;
  }
}

function scopeOf(projectId: string | null): string {
  return projectId === null ? "scope=studio" : `scope=project&project=${encodeURIComponent(projectId)}`;
}
