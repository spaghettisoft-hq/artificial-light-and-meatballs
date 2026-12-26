import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { type DataOf, type Entity, parseEntities } from "../protocol";
import type { Pending } from "./changes";

/** Where a file goes once the studio has it. */
export type UploadGoal =
  | { to: "library" }
  | { to: "references" }
  /** The picture of a scene. */
  | { to: "frame"; sceneId: string }
  /** The picture on a poster or a card, which is a cut. */
  | { to: "picture"; cutId: string }
  /** The look of a character or a set. */
  | { to: "entity"; kind: "character" | "set"; id: string; /** It counts as a photo of a real person, unless the studio had the file already. */ markPhoto?: true }
  /** What a product is known by. */
  | { to: "icon"; id: string }
  /** With what he says about a scene or somebody new. `id` is the picture's own there. */
  | { to: "note"; about: string; id: string };

export type Upload = {
  id: string;
  changeId: string;
  projectId: string | null;
  name: string;
  mime: string;
  blob: Blob;
  /** The studio strips the sound for good. */
  silentOnly: boolean;
  /** Unknown when absent. */
  rights?: DataOf<"asset">["rights"];
  /** What is in it, such as the clip that a frame was taken from. */
  madeFrom?: string[];
  workspace: "studio" | "private";
  /** Its project's references when absent, which is what older devices saved. */
  goal?: UploadGoal;
  /** Known once the file has been read, so a reload does not read it again. */
  sha256?: string;
  /** The studio had the same file before this one. */
  isKnown?: true;
  /** The studio said that it had none of it, right before the first bytes went. After a crash that tells its own copy from an older one. */
  isNew?: true;
  /** The change that marks it as a photo. Made when the file was added, so that happens once. */
  photoChangeId?: string;
  /** The director may still keep its sound until this time. */
  askUntil?: number;
};

export type Meta = {
  /** The last event this client has fully taken in. */
  cursor: number;
  /** Which kind of full copy this device has. See `COPY` in sync.ts. */
  copy?: number | string;
  /** How often the studio had come back from a backup when these copies were read. Older devices saved none, and then it never had. */
  epoch?: number;
  /** Projects whose entities are all here. */
  projects: string[];
};

interface Schema extends DBSchema {
  entities: { key: string; value: Entity };
  outbox: { key: string; value: Pending };
  meta: { key: string; value: Meta };
  uploads: { key: string; value: Upload };
}

export type Batch<E = Pending> = {
  entities?: readonly Entity[];
  /** Those of them that may also take the place of a copy of the same revision. */
  orEqual?: readonly string[];
  save?: readonly E[];
  remove?: readonly string[];
  meta?: Meta;
  /** Forget every server copy first. Waiting changes stay. */
  reset?: boolean;
};

export type Saved = { entities: Entity[]; outbox: Pending[]; meta: Meta | null; uploads: Upload[] };

/** The IndexedDB copy. Entities and the cursor are written together, so a crash leaves both or neither. */
export class Disk {
  private constructor(private readonly db: IDBPDatabase<Schema>) {}

  static async open(name: string): Promise<Disk> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(database) {
        database.createObjectStore("entities", { keyPath: "id" });
        database.createObjectStore("outbox", { keyPath: "id" });
        database.createObjectStore("meta");
        database.createObjectStore("uploads", { keyPath: "id" });
      },
    });
    return new Disk(db);
  }

  async load(): Promise<Saved> {
    const [entities, outbox, meta, uploads] = await Promise.all([
      this.db.getAll("entities"),
      this.db.getAll("outbox"),
      this.db.get("meta", "sync"),
      this.db.getAll("uploads"),
    ]);
    return { entities: parseEntities(entities), outbox, meta: meta ?? null, uploads };
  }

  async write(batch: Batch): Promise<void> {
    // The director's own edits have a lane to themselves. A keystroke never waits behind a large sync.
    if (batch.save?.length || batch.remove?.length) await this.writeOutbox(batch);
    if (!batch.entities?.length && !batch.meta && !batch.reset) return;
    const orEqual = new Set(batch.orEqual);
    const tx = this.db.transaction(["entities", "meta"], "readwrite");
    await whole(tx, async () => {
      const entities = tx.objectStore("entities");
      if (batch.reset) void entities.clear();
      for (const entity of batch.entities ?? []) {
        // Another tab may already have written a newer copy.
        const known = batch.reset ? undefined : await entities.get(entity.id);
        if (!known || known.rev < entity.rev || (known.rev === entity.rev && orEqual.has(entity.id))) void entities.put(entity);
      }
      if (batch.meta) void tx.objectStore("meta").put(batch.meta, "sync");
    });
  }

  private async writeOutbox({ save = [], remove = [] }: Batch): Promise<void> {
    const tx = this.db.transaction("outbox", "readwrite");
    await whole(tx, async () => {
      for (const pending of save) void tx.store.put(pending);
      for (const id of remove) void tx.store.delete(id);
    });
  }

  async outbox(): Promise<Pending[]> {
    return this.db.getAll("outbox");
  }

  async saveUpload(upload: Upload): Promise<void> {
    await this.db.put("uploads", upload);
  }

  async removeUpload(id: string): Promise<void> {
    await this.db.delete("uploads", id);
  }

  close(): void {
    this.db.close();
  }
}

/**
 * All of a transaction or none of it. Left alone, IndexedDB commits whatever was asked for before
 * something threw, and then a cursor can be past copies that were never written.
 */
async function whole(tx: { done: Promise<void>; abort: () => void }, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    tx.done.catch(() => undefined);
    tx.abort();
    throw error;
  }
  await tx.done;
}
