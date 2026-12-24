import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import type { Section } from "../protocol";
import type { Batch } from "./disk";
import { clearJournals, openOwners, readJournals, takingOver, writeJournal } from "./journal";
import { dropOldLines, oldLines } from "./old-typed";
import { Saver } from "./saver";

/** One line of a picture as he has typed it so far. */
export type TypedLine = {
  cutId: string;
  /** The card in the film as he saw it. Somebody may give it another look, without this line. A picture that is all there is to its cut has none. */
  seen?: Section;
  slot: string;
  words: string;
  /** What the line said before he began. Somebody else may write there before his words are saved. */
  before: string;
  /** What is saved there at this letter. After a crash it tells whether anybody wrote there since. Older releases didn't keep it. */
  says: string | undefined;
};

export type KeptLine = TypedLine & {
  id: string;
  /** The tab he typed it in. */
  owner: string;
  /** The tab that looks after it. Another one takes over when that is gone. */
  holder: string;
  at: number;
  /** His words are in a change. Only a journal says this, for as long as the line is still on disk. */
  done?: true;
};

interface Schema extends DBSchema {
  lines: { key: string; value: KeptLine };
}

/**
 * These have a database to themselves. A new kind of thing in the big one would need a new version of it,
 * which waits for every open tab to close, and which the release before this one couldn't open.
 */
export class LineDisk {
  private constructor(private readonly db: IDBPDatabase<Schema>) {}

  static async open(database: string): Promise<LineDisk> {
    return new LineDisk(await openDB<Schema>(nameOf(database), 1, { upgrade: (db) => void db.createObjectStore("lines", { keyPath: "id" }) }));
  }

  all = (): Promise<KeptLine[]> => this.db.getAll("lines");

  async write({ save = [], remove = [] }: Batch<KeptLine>): Promise<void> {
    const tx = this.db.transaction("lines", "readwrite");
    for (const line of save) void tx.store.put(line);
    for (const id of remove) void tx.store.delete(id);
    await tx.done;
  }

  close = (): void => this.db.close();
}

type Host = {
  database: string;
  disk: LineDisk | null;
  /** This tab. */
  owner: string;
  /** Runs once every change so far is really on this device. */
  whenSaved: (work: () => void) => void;
};

/**
 * Words he types on a picture, from the letter until they are in a change. A cut is large, so it is not
 * saved at every letter as a line of the script is. These are: first in the journal, and in IndexedDB a
 * few milliseconds later. The browser keeps localStorage to itself for seconds, so alone it is not enough.
 */
export class TypedLines {
  private readonly name: string;
  private readonly lines = new Map<string, KeptLine>();
  /** In a change now, and still on disk here. */
  private readonly leaving = new Map<string, KeptLine>();
  private readonly saver: Saver<KeptLine>;
  private last = 0;

  constructor(private readonly host: Host) {
    this.name = nameOf(host.database);
    this.saver = new Saver<KeptLine>(host.disk, () => this.protect());
    const old = oldLines();
    if (old.length === 0) return;
    this.put(old);
    this.whenLanded(() => dropOldLines(old));
  }

  /** Every letter comes through here. */
  keep(typed: TypedLine): void {
    const { owner } = this.host;
    const id = [owner, typed.cutId, typed.seen?.id ?? "", typed.slot].join("/");
    // What he saw before the first letter is what the words are compared with later, however long he types.
    const { before, seen } = this.lines.get(id) ?? typed;
    const line: KeptLine = { ...typed, before, ...(seen && { seen }), id, owner, holder: owner, at: this.now() };
    this.leaving.delete(id);
    this.put([line]);
  }

  /** What this tab looks after on a cut. */
  on(cutId: string): KeptLine[] {
    return [...this.lines.values()].filter((line) => line.cutId === cutId);
  }

  /**
   * Lines that were never saved, the oldest first: what tabs that are gone left behind, and what this one
   * couldn't save before. They are this tab's from then on, until it lets go of them.
   */
  async take(isWanted: (line: TypedLine) => boolean): Promise<KeptLine[]> {
    const asked = this.now();
    await takingOver(() => this.takeOver(isWanted));
    // Not what he has typed here since. The clock says nothing about other tabs: it may have been put back.
    const isSince = ({ owner, at }: KeptLine) => owner === this.host.owner && at > asked;
    return [...this.lines.values()].filter((line) => !isSince(line) && isWanted(line)).sort((a, b) => a.at - b.at);
  }

  private async takeOver(isWanted: (line: TypedLine) => boolean): Promise<void> {
    const { owner, disk } = this.host;
    const open = await openOwners();
    const isAlive = (tab: string) => tab === owner || open.has(tab);
    const saved = await disk?.all().catch(() => []);
    const found = new Map(saved?.map((line) => [line.id, line]));
    const journals = readJournals<KeptLine>(this.name, isAlive);
    for (const line of journals.entries) if ((found.get(line.id)?.at ?? 0) <= line.at) found.set(line.id, line);
    const left = [...found.values()].filter(({ holder }) => !isAlive(holder));
    const done = left.filter((line) => line.done);
    // One for a cut that isn't open here stays free for the tab that opens it.
    const others = journals.entries.filter((line) => found.get(line.id) === line && !line.done && !isWanted(line));
    this.put([...others, ...left.filter((line) => !line.done && isWanted(line)).map((line) => ({ ...line, holder: owner }))]);
    this.saver.queue({ remove: done.map(({ id }) => id) });
    this.whenLanded(() => clearJournals(this.name, journals.owners));
    await this.saver.idle();
  }

  /** Call this when the words are in a change. They stay here until that is on disk. */
  letGo(lines: readonly KeptLine[]): void {
    const going = lines.filter((line) => this.lines.get(line.id) === line).map((line): KeptLine => ({ ...line, done: true }));
    if (going.length === 0) return;
    for (const line of going) {
      this.lines.delete(line.id);
      this.leaving.set(line.id, line);
    }
    // The change is in its own journal by now, so a page that closes here doesn't bring them back later.
    this.protect();
    const isLeaving = (line: KeptLine) => this.leaving.get(line.id) === line;
    this.host.whenSaved(() => {
      this.saver.queue({ remove: going.filter(isLeaving).map(({ id }) => id) });
      this.whenLanded(() => {
        for (const line of going.filter(isLeaving)) this.leaving.delete(line.id);
        this.protect();
      });
    });
  }

  close(): void {
    this.saver.close();
    this.host.disk?.close();
  }

  private put(lines: readonly KeptLine[]): void {
    for (const line of lines) if (line.holder === this.host.owner || !this.host.disk) this.lines.set(line.id, line);
    this.saver.queue({ save: lines });
    this.protect();
  }

  /** No two are the same, so what came first is first. */
  private now(): number {
    this.last = Math.max(Date.now(), this.last + 1);
    return this.last;
  }

  private protect(): void {
    writeJournal(this.name, this.host.owner, [...(this.host.disk ? this.saver.unsaved() : this.lines.values()), ...this.leaving.values()]);
  }

  private whenLanded(work: () => void): void {
    if (this.host.disk) this.saver.whenLanded(work);
    else work();
  }
}

/** The outbox reads every journal that starts with its own name, so this one can't. */
const nameOf = (database: string) => `typed:${database}`;
