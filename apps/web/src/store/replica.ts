import { compareRank, type Entity, type EntityOf, type Kind } from "../protocol";
import { applyOps, type Pending } from "./changes";
import { same } from "./same";

/**
 * Everything on screen, in memory. `server` is what the server last said. What the screen sees is
 * that copy with the director's waiting changes laid on top, so a late reply can never undo his typing.
 */
export class Replica {
  private readonly server = new Map<string, Entity>();
  private readonly visible = new Map<string, Entity>();
  private lists = new Map<string, Entity[]>();
  private stale = new Map<string, Entity[]>();
  private readonly listeners = new Set<() => void>();
  /** Deleted by somebody else, and still here because the director is writing in it. */
  private readonly kept = new Set<string>();
  private quiet = 0;
  private changed = false;

  constructor(
    private readonly waiting: () => readonly Pending[],
    /** Says whether something deleted elsewhere has to stay, because the director is writing in it. */
    private readonly inUse: (id: string) => boolean = () => false,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Groups several updates into one render. */
  batch(work: () => void): void {
    this.quiet += 1;
    try {
      work();
    } finally {
      this.quiet -= 1;
      this.flush();
    }
  }

  /** Everything the studio ever said something about here. */
  get ids(): Iterable<string> {
    return this.server.keys();
  }

  serverCopy(id: string): Entity | undefined {
    return this.server.get(id);
  }

  get(id: string): Entity | undefined {
    const entity = this.visible.get(id);
    return entity?.deleted ? undefined : entity;
  }

  /** As `get`, but a deleted entity is still there. Undo needs it. */
  peek(id: string): Entity | undefined {
    return this.visible.get(id);
  }

  /** Live entities of a kind in their order. The same array comes back until one of them changes. */
  list<K extends Kind>(kind: K, projectId?: string | null): EntityOf<K>[] {
    const key = listKey(kind, projectId);
    const known = this.lists.get(key);
    // Lists are filed under their kind, so every entity in this one has kind K.
    if (known) return known as EntityOf<K>[];
    const found: Entity[] = [];
    for (const entity of this.visible.values()) {
      if (entity.kind !== kind || entity.deleted) continue;
      if (projectId === undefined || entity.projectId === projectId) found.push(entity);
    }
    found.sort((a, b) => compareRank(orderOf(a), orderOf(b)) || compareRank(a.id, b.id));
    const last = this.stale.get(key);
    const list = last?.length === found.length && last.every((entity, index) => entity === found[index]) ? last : found;
    this.lists.set(key, list);
    return list as EntityOf<K>[];
  }

  /**
   * Takes server copies that are newer than ours and returns the ones it took. With `orEqual`, one of the
   * same revision counts too, if it says something else. Only a whole copy read by this very build may
   * ask for that, because an older one leaves out what it does not know.
   */
  accept(entities: readonly Entity[], orEqual = false): Entity[] {
    const newer = entities.filter((entity) => {
      const known = this.server.get(entity.id);
      return !known || entity.rev > known.rev || (orEqual && entity.rev === known.rev && !same(entity.data, known.data));
    });
    for (const entity of newer) this.server.set(entity.id, entity);
    this.refresh(newer.map((entity) => entity.id));
    return newer;
  }

  /** Recomputes what the screen sees for these entities. */
  refresh(ids: Iterable<string>): void {
    // Something kept on screen because of a line in it can go once that line has moved.
    const asked = new Set([...ids, ...this.kept]);
    const gone = [...asked].filter((id) => !this.show(id, this.layered(id)));
    for (const id of gone) {
      const entity = this.layered(id);
      if (!entity || !this.server.get(id)?.deleted || !this.inUse(id)) {
        this.kept.delete(id);
        continue;
      }
      this.kept.add(id);
      this.show(id, { ...entity, deleted: false });
    }
    for (const id of asked) if (!gone.includes(id)) this.kept.delete(id);
    this.flush();
  }

  /** The server's copy with the director's waiting changes on top. */
  private layered(id: string): Entity | undefined {
    let entity = this.server.get(id);
    for (const pending of this.waiting()) entity = applyOps(entity, id, pending.ops, pending.at);
    return entity;
  }

  /** Puts a copy on screen. False when that leaves nothing to see. */
  private show(id: string, entity: Entity | undefined): boolean {
    const old = this.visible.get(id);
    if (entity !== old) {
      if (entity) this.visible.set(id, entity);
      else this.visible.delete(id);
      for (const each of [old, entity]) if (each) this.forget(each);
      this.changed = true;
    }
    return entity !== undefined && !entity.deleted;
  }

  clear(): void {
    const ids = [...this.visible.keys()];
    this.server.clear();
    this.refresh(ids);
  }

  /** Tells the screen about something that is not an entity, such as the connection. */
  poke(): void {
    this.changed = true;
    this.flush();
  }

  private forget(entity: Entity): void {
    for (const key of [listKey(entity.kind, undefined), listKey(entity.kind, entity.projectId)]) {
      const list = this.lists.get(key);
      if (list) this.stale.set(key, list);
      this.lists.delete(key);
    }
  }

  private flush(): void {
    if (this.quiet > 0 || !this.changed) return;
    this.changed = false;
    for (const listener of [...this.listeners]) listener();
  }
}

const listKey = (kind: Kind, projectId: string | null | undefined) =>
  projectId === undefined ? kind : `${kind}:${projectId ?? "studio"}`;

const orderOf = (entity: Entity) => ("order" in entity.data ? entity.data.order : "");
