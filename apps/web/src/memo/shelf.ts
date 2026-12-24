import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import type { Phrase } from "./phrases";

/** A draft of a part of a phrase, up to a short pause. */
export type Piece = Phrase & { jobId: string; /** Missing when it never came. */ text?: string };

export type Asked = Phrase & {
  /** Made before it is asked for, so asking twice is asking once. */
  jobId: string;
  /** How many jobs for it have failed before this one. */
  failed: number;
  /** Missing until they are here. Empty when nobody spoke. */
  text?: string;
  /** What was heard of it while he said it, and when. */
  pieces?: Piece[];
};

export type Memo = {
  id: string;
  /** The field he said it to. */
  box: string;
  /** When its first sound was heard, on `clock`. */
  startedAt: number;
  phrases: Asked[];
  /** Nothing more is coming. Without it the app closed while he was talking. */
  isOver: boolean;
};

/** A piece of a memo, and where it starts in bytes. */
export type Part = { memoId: string; at: number; sound: ArrayBuffer };

/** Where a memo is kept until all of its words are in the box. */
export type Shelf = {
  all: () => Promise<Memo[]>;
  save: (memo: Memo) => Promise<void>;
  add: (part: Part) => Promise<void>;
  /** The parts from the one that holds this byte on, but no more than `most`. */
  from: (memoId: string, at: number, most: number) => Promise<Part[]>;
  /** False when it is still there. */
  remove: (memoId: string) => Promise<boolean>;
};

interface Schema extends DBSchema {
  memos: { key: string; value: Memo };
  parts: { key: [string, number]; value: Part };
}

/** In a database of its own, for the reasons in `store/typed.ts`. */
export class MemoDisk implements Shelf {
  private constructor(private readonly db: IDBPDatabase<Schema>) {}

  static async open(database: string): Promise<MemoDisk> {
    const db = await openDB<Schema>(`memos:${database}`, 1, {
      upgrade(made) {
        made.createObjectStore("memos", { keyPath: "id" });
        made.createObjectStore("parts", { keyPath: ["memoId", "at"] });
      },
    });
    return new MemoDisk(db);
  }

  all = (): Promise<Memo[]> => this.db.getAll("memos");

  save = async (memo: Memo): Promise<void> => void (await this.db.put("memos", memo));

  add = async (part: Part): Promise<void> => void (await this.db.put("parts", part));

  async from(memoId: string, at: number, most: number): Promise<Part[]> {
    const tx = this.db.transaction("parts");
    const before = await tx.store.openKeyCursor(IDBKeyRange.bound([memoId, 0], [memoId, at]), "prev");
    if (!before) return [];
    return tx.store.getAll(IDBKeyRange.bound(before.key, [memoId, Number.POSITIVE_INFINITY]), most);
  }

  async remove(memoId: string): Promise<boolean> {
    const tx = this.db.transaction(["memos", "parts"], "readwrite");
    void tx.objectStore("memos").delete(memoId);
    void tx.objectStore("parts").delete(IDBKeyRange.bound([memoId, 0], [memoId, Number.POSITIVE_INFINITY]));
    await tx.done;
    return true;
  }

  close = (): void => this.db.close();
}

/** Only as long as the app is open. */
export class MemoryShelf implements Shelf {
  private readonly memos = new Map<string, Memo>();
  private readonly parts = new Map<string, Part[]>();

  all = async (): Promise<Memo[]> => [...this.memos.values()];
  save = async (memo: Memo): Promise<void> => void this.memos.set(memo.id, structuredClone(memo));
  add = async (part: Part): Promise<void> => void this.parts.set(part.memoId, [...(this.parts.get(part.memoId) ?? []), part]);
  from = async (memoId: string, at: number, most: number): Promise<Part[]> =>
    (this.parts.get(memoId) ?? []).filter((part) => part.at + part.sound.byteLength > at).slice(0, most);
  remove = async (memoId: string): Promise<boolean> => {
    this.memos.delete(memoId);
    this.parts.delete(memoId);
    return true;
  };
}

/**
 * The disk, and memory for what it won't take. A private window may refuse everything and a full disk
 * anything. Then his words still arrive, and only closing the app too soon loses the rest.
 */
export class SafeShelf implements Shelf {
  private readonly memory = new MemoryShelf();
  constructor(private readonly disk: Shelf | null) {}

  static async open(database: string): Promise<SafeShelf> {
    return new SafeShelf(await MemoDisk.open(database).catch(() => null));
  }

  all = async (): Promise<Memo[]> => this.disk?.all().catch(() => []) ?? [];

  save = async (memo: Memo): Promise<void> => void (await this.disk?.save(memo).catch(() => undefined));

  async add(part: Part): Promise<void> {
    if (!this.disk) return this.memory.add(part);
    await this.disk.add(part).catch(() => this.memory.add(part));
  }

  async from(memoId: string, at: number, most: number): Promise<Part[]> {
    const [kept = [], held] = await Promise.all([this.disk?.from(memoId, at, most).catch(() => []), this.memory.from(memoId, at, most)]);
    return [...kept, ...held].sort((a, b) => a.at - b.at).slice(0, most);
  }

  async remove(memoId: string): Promise<boolean> {
    const [isGone = true] = await Promise.all([this.disk?.remove(memoId).catch(() => false), this.memory.remove(memoId)]);
    return isGone;
  }
}
