import type { DataOf, Entity, EntityOf, Kind, Op } from "../../web/src/protocol/index.ts";
import type { Reader } from "../../web/src/store/reader.ts";

/** A film at one moment, for the web app's own code to read. The same list comes back each time, as it expects. */
export class Reading implements Reader {
  private readonly entities: ReadonlyMap<string, Entity>;
  private readonly lists = new Map<string, Entity[]>();

  constructor(entities: readonly Entity[]) {
    this.entities = new Map(entities.map((entity) => [entity.id, entity]));
  }

  get<K extends Kind>(kind: K, id: string | null | undefined): EntityOf<K> | undefined {
    const found = id ? this.entities.get(id) : undefined;
    // `kind` was just compared, which is the pairing the union describes.
    return found?.kind === kind ? (found as EntityOf<K>) : undefined;
  }

  list<K extends Kind>(kind: K, projectId?: string | null): EntityOf<K>[] {
    const key = `${kind}/${projectId === undefined ? "*" : projectId}`;
    const known = this.lists.get(key) ?? [...this.entities.values()].filter((one) => one.kind === kind && (projectId === undefined || one.projectId === projectId)).sort(byOrder);
    this.lists.set(key, known);
    return known as EntityOf<K>[];
  }

  /** The same film once these steps are done. */
  after(ops: readonly Op[], projectId: string): Reading {
    const next = new Map(this.entities);
    for (const op of ops) {
      const entity = next.get(op.id);
      if (op.op === "delete") next.delete(op.id);
      else if (op.op === "create") next.set(op.id, { id: op.id, kind: op.kind, projectId, rev: 0, data: op.data } as unknown as Entity);
      else if (entity) {
        const data = Object.fromEntries(Object.entries({ ...entity.data, ...op.patch }).filter(([, value]) => value !== null));
        next.set(op.id, { ...entity, data: data as DataOf<Kind> } as Entity);
      }
    }
    return new Reading([...next.values()]);
  }
}

const orderOf = ({ data }: Entity): string => ("order" in data && typeof data.order === "string" ? data.order : "");
const byOrder = (a: Entity, b: Entity): number => compare(orderOf(a), orderOf(b)) || compare(a.id, b.id);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
