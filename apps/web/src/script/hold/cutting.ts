import type { Frame, Stroke, Table } from "./table";
import type { Piece, VersionRow } from "./version";
import { WIDEST } from "./rows";
import { between, clamp, ease, mix } from "./ease";

/** Milliseconds from when a cut begins: the light stands there, the line is cut, the piece lifts, and goes into its frame. */
const CUT = { line: 120, lifts: 300, leaves: 480, lands: 1_080, named: 1_350 };
/** Scenes that came together are still cut one after the other. */
const APART_MS = 620;
const ASIDE_MS = 800;
/**
 * Before the first scene the cutter reads for 15 to 20 seconds, and sometimes for 45. Nobody knows which, so the
 * light gets slower the further it is: four fifths after 17 seconds, and still on its way after 45.
 */
const PACE_MS = 11_000;
const READS_MS = 60_000;
const read = (ms: number): number => (ms <= 0 ? 0 : 1 - Math.exp(-Math.min(ms, READS_MS) / PACE_MS));
/** Then the light goes on a little into the next scene, and stands. */
const GOES_ON_MS = 5_000;
const LIFT = 7;
/** About as many letters as one scene has, to know how large the frames may be before all of them are there. */
const LETTERS = 125;

/** `isClean` is a cut in the column, and not one that only sorts what is in frames already. Its frame is on its way from `from` since `moved`. */
type Cutting = { id: string; at: number; index: number; isClean: boolean; rows: readonly string[]; title: number; from: Frame | undefined; moved: number; again: boolean; sure: number };
type Way = { from: Stroke; at: number; isCut: boolean };

const NEVER = Number.NEGATIVE_INFINITY;
const along = (from: Stroke, to: Stroke, part: number): Stroke => [mix(from[0], to[0], part), mix(from[1], to[1], part), mix(from[2], to[2], part)];

/**
 * The script being cut into scenes: which row stands where, and where the light is. It only follows what the cutter
 * has decided, and knows nothing about how it is drawn.
 */
export class Scissors {
  private readonly isCalm: boolean;
  private table: Table | undefined;
  private rows: readonly VersionRow[] = [];
  private readonly rowOf = new Map<string, VersionRow>();
  private readonly pieces = new Map<string, Cutting>();
  private readonly pieceOf = new Map<string, Cutting>();
  /** The first line of each part takes its title along. */
  private readonly titleOf = new Map<string, string>();
  private readonly ways = new Map<string, Way>();
  private frames: readonly Frame[] = [];
  /** When the column goes to the side. Nothing is cut before that. */
  private began: number | undefined;
  /** When it began to go over all of them once more. */
  private mends: number | undefined;

  constructor(isCalm: boolean) {
    this.isCalm = isCalm;
  }

  get isOn(): boolean {
    return this.began !== undefined;
  }

  /** `isNew` is false for somebody who comes in while it goes on. What is there then stands there already. */
  show(now: number, { table, shape, rows, pieces, isNew }: { table: Table; shape: number; rows: readonly VersionRow[]; pieces: readonly Piece[]; isNew: boolean }): void {
    const isStill = this.isCalm || !isNew;
    this.began ??= isStill ? NEVER : now;
    const isResized = this.table !== undefined && this.table !== table;
    const stood = new Map(rows.map(({ key }) => [key, this.isOn && this.rowOf.has(key) ? this.at(key, now) : undefined]));
    const were = new Map([...this.pieces.values()].map((piece) => [piece.id, this.frameOf(piece, now)]));
    const letters = rows.reduce((sum, { kind, length }) => sum + (kind === "title" ? 0 : length), 0);
    this.table = table;
    this.rows = rows;
    this.rowOf.clear();
    let title: string | undefined;
    this.titleOf.clear();
    for (const row of rows) {
      this.rowOf.set(row.key, row);
      if (row.kind === "title") title = row.key;
      else if (title) {
        this.titleOf.set(title, row.key);
        title = undefined;
      }
    }

    const next = table.sheet(Math.max(pieces.length, Math.ceil(letters / LETTERS)), shape);
    const isLaidOut = next.length !== this.frames.length;
    this.frames = next;

    if (!pieces.some(({ again }) => again)) this.mends = undefined;
    else this.mends ??= isStill ? NEVER : now;
    const ids = new Set(pieces.map(({ id }) => id));
    const wasIn = new Map(this.pieceOf);
    let last = Math.max(this.began + (isStill ? 0 : ASIDE_MS), ...[...this.pieces.values()].map(({ at }) => at + APART_MS));
    for (const id of this.pieces.keys()) if (!ids.has(id)) this.pieces.delete(id);
    this.pieceOf.clear();
    for (const [index, piece] of pieces.entries()) {
      const known = this.pieces.get(piece.id);
      if (known) {
        const isGoing = !isStill && !isResized && (isLaidOut || known.index !== index);
        this.pieces.set(piece.id, { ...known, index, title: piece.title, again: piece.again, ...(known.again && !piece.again && { sure: isStill ? NEVER : now }), ...(isGoing ? { from: were.get(piece.id), moved: now } : isResized && { moved: NEVER }) });
      } else {
        const isClean = !piece.rows.some((key) => wasIn.has(key));
        const at = isStill ? NEVER : isClean ? Math.max(now, last) : now;
        if (isClean) last = at + APART_MS;
        this.pieces.set(piece.id, { id: piece.id, at, index, title: piece.title, rows: piece.rows, isClean, from: undefined, moved: NEVER, again: piece.again, sure: at });
      }
      const cutting = this.pieces.get(piece.id);
      if (cutting) for (const key of piece.rows) this.pieceOf.set(key, cutting);
    }
    // Whatever has another place from now on goes there from where it is.
    for (const { key } of rows) {
      const [was, is, from] = [wasIn.get(key), this.pieceOf.get(key), stood.get(key)];
      if (was?.id === is?.id) continue;
      if (from && !isStill) this.ways.set(key, { from, at: is?.at ?? now, isCut: is?.isClean === true });
      else this.ways.delete(key);
    }
    if (isResized) this.ways.clear();
  }

  /** The column, wherever it is on its way to the side. */
  private inColumn({ row, length }: VersionRow, now: number): Stroke {
    const { table, rows } = this;
    if (!table) return [0, 0, 0];
    const deep = (rows.at(-1)?.row ?? 0) + 1;
    return along(table.column(row, deep, length), table.script(row, deep, length), ease(between(now, this.began ?? now, (this.began ?? now) + ASIDE_MS)));
  }

  private inFrame(key: string, piece: Cutting, now: number): Stroke {
    const own = piece.rows;
    const frame = this.frameOf(piece, now);
    const row = this.rowOf.get(key);
    if (!frame || !row) return [0, 0, 0];
    const step = Math.min(frame.high / 7, (frame.high * 0.78) / Math.max(1, own.length));
    const length = frame.wide * 0.76 * Math.min(1, row.length / WIDEST);
    return [frame.x + (frame.wide - length) / 2, frame.y + frame.high / 2 + (own.indexOf(key) - (own.length - 1) / 2) * step, length];
  }

  /** Where a row stands. */
  at(key: string, now: number): Stroke {
    const row = this.rowOf.get(key);
    if (!row) return [0, 0, 0];
    const piece = this.pieceOf.get(this.titleOf.get(key) ?? key);
    if (row.kind === "title") {
      const [x, y, length] = this.inColumn(row, now);
      return [x, y - (piece ? LIFT * ease(between(now, piece.at + CUT.lifts, piece.at + CUT.leaves)) : 0), length];
    }
    const [place, way] = [piece ? this.inFrame(key, piece, now) : this.inColumn(row, now), this.ways.get(key)];
    if (!way) return place;
    const up = way.isCut ? LIFT * ease(between(now, way.at + CUT.lifts, way.at + CUT.leaves)) : 0;
    const part = way.isCut ? between(now, way.at + CUT.leaves, way.at + CUT.lands) : between(now, way.at, way.at + 500);
    return along([way.from[0], way.from[1] - up, way.from[2]], place, ease(part));
  }

  /** The title of a part has said what it had to once its first scene is cut. The scene has its own. */
  brightness(key: string, now: number): number {
    const first = this.titleOf.get(key);
    const piece = first === undefined ? undefined : this.pieceOf.get(first);
    if (!piece) return 1;
    return piece.isClean ? 1 - between(now, piece.at + CUT.lifts, piece.at + CUT.leaves + 150) : 0;
  }

  private frameOf({ index, from, moved }: Cutting, now: number): Frame | undefined {
    const to = this.frames[index];
    const part = ease(between(now, moved, moved + 500));
    if (!to || !from || part === 1) return to;
    return { x: mix(from.x, to.x, part), y: mix(from.y, to.y, part), wide: mix(from.wide, to.wide, part), high: mix(from.high, to.high, part) };
  }

  /** The frames that are there by now. `drawn` is how much of its edge, and `named` how much of its title. */
  sheet(now: number): { index: number; frame: Frame; drawn: number; named: number; bright: number; title: Stroke }[] {
    return [...this.pieces.values()].flatMap((piece) => {
      const { index, title, isClean } = piece;
      // One that only changed has nothing to wait for.
      const at = isClean ? piece.at : piece.at - CUT.leaves;
      const frame = this.frameOf(piece, now);
      const drawn = ease(between(now, at + CUT.leaves, at + CUT.lands));
      const named = between(now, at + CUT.lands - 150, at + CUT.named);
      const long = frame ? Math.min(frame.wide - 20, title * 3.4) : 0;
      return frame && drawn > 0 ? [{ index, frame, drawn, named, bright: this.sureness(piece, now), title: [frame.x + 18, frame.y + frame.high + 10, Math.max(0, long)] as Stroke }] : [];
    });
  }

  /** What is still to be gone over steps back, and comes forward again when it is sure. */
  private sureness({ again, sure }: Cutting, now: number): number {
    if (this.mends === undefined) return mix(0.5, 1, between(now, sure, sure + 400));
    return again ? mix(1, 0.5, between(now, this.mends, this.mends + 400)) : mix(0.5, 1, between(now, sure, sure + 400));
  }

  /** How bright a row in a frame is, and how much of the light is on it. It goes over all of them once, and from the first one that is sure on it stands at the next. */
  inLight(key: string, now: number): { bright: number; light: number } {
    const piece = this.pieceOf.get(key);
    if (!piece) return { bright: 1, light: 0 };
    const bright = piece.isClean && now < piece.at + CUT.lands ? 1 : this.sureness(piece, now);
    if (this.mends === undefined || this.mends === NEVER || this.isCalm) return { bright, light: 0 };
    const all = [...this.pieces.values()];
    const sure = all.filter(({ again }) => !again);
    if (sure.length > 0) {
      const since = between(now, Math.max(...sure.map((one) => one.sure)), Math.max(...sure.map((one) => one.sure)) + 300);
      return { bright, light: piece.index === sure.length ? since : piece.index === sure.length - 1 ? 1 - since : 0 };
    }
    const since = now - this.mends - 300;
    return { bright, light: clamp(since / 400) * Math.exp(-(((piece.index + 0.5 - read(since) * all.length) / 0.7) ** 2)) };
  }

  /** The scene that a row was cut into, once it has its frame. */
  sceneOf(key: string, now: number): number | undefined {
    const piece = this.pieceOf.get(key);
    return piece && (!piece.isClean || now >= piece.at + CUT.leaves) ? piece.index : undefined;
  }

  /** The cuts that are being made: how far each is, and how much of it is still to be seen. */
  lines(now: number): { at: Stroke; part: number; alpha: number }[] {
    return [...this.pieces.values()].flatMap((piece) => {
      const y = this.edgeOf(piece, now);
      if (!piece.isClean || y === undefined || now < piece.at + CUT.line || now > piece.at + CUT.lands) return [];
      const [x, wide] = this.across(now);
      return [{ at: [x - 10, y, wide + 20] as Stroke, part: ease(between(now, piece.at + CUT.line, piece.at + CUT.lifts + 60)), alpha: 1 - between(now, piece.at + CUT.leaves, piece.at + CUT.lands - 200) }];
    });
  }

  private across(now: number): [number, number] {
    const [x, , wide] = this.inColumn({ key: "", group: 0, row: 0, length: WIDEST, kind: "line", from: undefined }, now);
    return [x, wide];
  }

  /** Right under the last row of a scene, in the column. */
  private edgeOf({ rows }: Cutting, now: number): number | undefined {
    const last = this.rowOf.get(rows.at(-1) ?? "");
    if (!last) return undefined;
    const next = this.rows.find(({ row }) => row > last.row);
    const y = this.inColumn(last, now)[1];
    return next ? (y + this.inColumn(next, now)[1]) / 2 : y + 3;
  }

  /** How high the light is, and how bright. It goes down the script once, and from the first cut on it stands where the last one was. */
  light(now: number): { y: number; alpha: number } | undefined {
    if (this.isCalm || this.began === undefined || this.began === NEVER || this.rows.length === 0) return undefined;
    const cut = [...this.pieces.values()].filter(({ at, isClean }) => isClean && at <= now).sort((a, b) => a.at - b.at);
    const [first, last] = [this.rows[0], this.rows.at(-1)];
    const starts = this.began + ASIDE_MS + 150;
    if (!first || !last || now < starts) return undefined;
    const piece = cut.at(-1);
    if (!piece) {
      return { y: mix(this.inColumn(first, now)[1], this.inColumn(last, now)[1], read(now - starts)), alpha: clamp((now - starts) / 400) };
    }
    const y = this.edgeOf(piece, now);
    const rest = this.rows.filter(({ key, kind }) => kind !== "title" && !this.pieceOf.has(key)).length;
    if (y === undefined) return undefined;
    const isLast = rest === 0 && cut.length === this.pieces.size;
    const goes = 1 - (1 - between(now, piece.at + CUT.leaves, piece.at + CUT.leaves + GOES_ON_MS)) ** 3;
    // From wherever it was reading it goes to the first cut.
    const was = cut.length === 1 ? mix(this.inColumn(first, now)[1], this.inColumn(last, now)[1], read(piece.at - starts)) : y;
    return { y: mix(was, y, ease(between(now, piece.at, piece.at + CUT.lifts))) + (isLast ? 0 : 14 * goes), alpha: clamp((now - piece.at) / CUT.line + (cut.length === 1 ? 1 : 0)) * (isLast ? 1 - between(now, piece.at + CUT.leaves, piece.at + CUT.lands) : 1) };
  }

  /** Something goes from one place to another. */
  isMoving(now: number): boolean {
    if (this.began === undefined) return false;
    return now < this.began + ASIDE_MS || [...this.pieces.values()].some(({ at, moved, sure }) => now < at + CUT.named || now < moved + 500 || now < sure + 400) || (this.mends !== undefined && now < this.mends + 400) || [...this.ways.values()].some(({ at }) => now < at + CUT.lands);
  }

  /** Only the light goes on, and slowly. */
  isReading(now: number): boolean {
    if (this.isCalm || this.began === undefined) return false;
    // Also for somebody who came back while it was cut.
    if (this.mends !== undefined && now < this.mends + 300 + READS_MS) return true;
    if (this.began === NEVER) return false;
    const last = Math.max(NEVER, ...[...this.pieces.values()].map(({ at }) => at));
    return last === NEVER ? now < this.began + ASIDE_MS + 150 + READS_MS : now < last + CUT.leaves + GOES_ON_MS;
  }
}
