import { type Bytes, DocumentError, type Unpacker } from "./unpack";

/*
 * What a PDF is made of: numbered objects, some of them packed together in others. This reads them from the first
 * byte to the last and doesn't trust the table at the end, which many programs get wrong.
 */

export type Name = { kind: "name"; name: string };
/** An operator of a page, or a word such as `endobj`. */
type Word = { kind: "word"; word: string };
type Ref = { kind: "ref"; id: number };
type Text = { kind: "text"; bytes: Uint8Array };
export type Dict = { kind: "dict"; entries: ReadonlyMap<string, Value> };
/** `at` is where its bytes begin in the file. */
export type Stream = { kind: "stream"; dict: Dict; at: number };
export type Value = null | boolean | number | Name | Word | Ref | Text | Dict | Stream | Value[];

type Kind = Exclude<Value, null | boolean | number | Value[]>["kind"];
export const is = <K extends Kind>(value: Value | undefined, kind: K): value is Extract<Value, { kind: K }> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && value.kind === kind;

const code = (letter: string): number => letter.charCodeAt(0);
const SPACES = new Set([0, 9, 10, 12, 13, 32]);
const MARKS = new Set([..."()<>[]{}/%"].map(code));
const ESCAPES: Readonly<Record<string, number>> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
const MOST_NESTED = 100;

/** Reads values one after the other, in a file, in a page or in a table of letters. */
export class Lexer {
  constructor(
    private readonly bytes: Uint8Array,
    public at = 0,
  ) {}

  /** Undefined at the end. */
  next(depth = 0): Value | undefined {
    if (depth > MOST_NESTED) throw new DocumentError("It is damaged.");
    this.skip();
    const { bytes } = this;
    const first = bytes[this.at];
    if (first === undefined) return undefined;
    const second = bytes[this.at + 1];
    this.at += 1;
    if (first === code("/")) return { kind: "name", name: this.name() };
    if (first === code("(")) return { kind: "text", bytes: this.literal() };
    if (first === code("<") && second !== code("<")) return { kind: "text", bytes: this.hex() };
    if (first === code("<")) {
      this.at += 1;
      return this.dict(depth);
    }
    if (first === code("[")) return this.list("]", depth);
    if (first === code(">") && second === code(">")) {
      this.at += 1;
      return { kind: "word", word: ">>" };
    }
    if (MARKS.has(first)) return { kind: "word", word: String.fromCharCode(first) };
    this.at -= 1;
    return this.plain();
  }

  private skip(): void {
    for (;;) {
      const byte = this.bytes[this.at];
      if (byte === code("%")) while (this.at < this.bytes.length && this.bytes[this.at] !== 10 && this.bytes[this.at] !== 13) this.at += 1;
      else if (byte !== undefined && SPACES.has(byte)) this.at += 1;
      else return;
    }
  }

  private run(): string {
    const from = this.at;
    for (let byte = this.bytes[this.at]; byte !== undefined && !SPACES.has(byte) && !MARKS.has(byte); byte = this.bytes[this.at]) this.at += 1;
    return latin(this.bytes.subarray(from, this.at));
  }

  private name(): string {
    return this.run().replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  }

  private plain(): Value {
    const word = this.run();
    if (/^[+-]*\d*\.?\d*(?:-\d*)?$/.test(word) && /\d/.test(word)) {
      const number = Number.parseFloat(word.replace(/^[+-]*(?=[+-])/, ""));
      return Number.isInteger(number) && number >= 0 && /^\d+$/.test(word) ? this.refOr(number) : number;
    }
    if (word === "true" || word === "false") return word === "true";
    return word === "null" ? null : { kind: "word", word };
  }

  /** `12 0 R` is the object with that number. */
  private refOr(id: number): Value {
    const { bytes } = this;
    let at = this.at;
    const spaces = () => {
      const from = at;
      while (SPACES.has(bytes[at] ?? -1)) at += 1;
      return at > from;
    };
    if (!spaces()) return id;
    const digits = at;
    while ((bytes[at] ?? 0) >= 48 && (bytes[at] ?? 0) <= 57) at += 1;
    if (at === digits || !spaces() || bytes[at] !== code("R")) return id;
    const after = bytes[at + 1];
    if (after !== undefined && !SPACES.has(after) && !MARKS.has(after)) return id;
    this.at = at + 1;
    return { kind: "ref", id };
  }

  private literal(): Uint8Array {
    const { bytes } = this;
    const found: number[] = [];
    let open = 1;
    while (this.at < bytes.length) {
      const byte = bytes[this.at++] ?? 0;
      if (byte === code("(")) open += 1;
      if (byte === code(")") && --open === 0) break;
      if (byte === 13) {
        // Every end of a line in it counts as this one.
        if (bytes[this.at] === 10) this.at += 1;
        found.push(10);
      } else if (byte === code("\\")) this.escaped(found);
      else found.push(byte);
    }
    return Uint8Array.from(found);
  }

  private escaped(found: number[]): void {
    const { bytes } = this;
    const byte = bytes[this.at++] ?? 0;
    const letter = String.fromCharCode(byte);
    if (/[0-7]/.test(letter)) {
      let value = byte - 48;
      for (let digits = 1; digits < 3 && /[0-7]/.test(String.fromCharCode(bytes[this.at] ?? 0)); digits += 1) value = value * 8 + (bytes[this.at++] ?? 48) - 48;
      found.push(value & 255);
    } else if (byte === 13 || byte === 10) {
      // The line goes on in the next one.
      if (byte === 13 && bytes[this.at] === 10) this.at += 1;
    } else found.push(ESCAPES[letter] ?? byte);
  }

  private hex(): Uint8Array {
    const from = this.at;
    while (this.at < this.bytes.length && this.bytes[this.at] !== code(">")) this.at += 1;
    const digits = latin(this.bytes.subarray(from, this.at)).replace(/[^0-9a-f]/gi, "");
    this.at += 1;
    return Uint8Array.from({ length: Math.ceil(digits.length / 2) }, (_, index) => Number.parseInt(digits.slice(index * 2, index * 2 + 2).padEnd(2, "0"), 16));
  }

  private list(end: string, depth: number): Value[] {
    const all: Value[] = [];
    for (;;) {
      const value = this.next(depth + 1);
      if (value === undefined || (is(value, "word") && value.word === end)) return all;
      all.push(value);
    }
  }

  private dict(depth: number): Dict {
    const all = this.list(">>", depth);
    const entries = new Map<string, Value>();
    for (let index = 0; index + 1 < all.length; index += 2) {
      const [key, value] = [all[index], all[index + 1]];
      if (is(key, "name") && value !== undefined) entries.set(key.name, value);
    }
    return { kind: "dict", entries };
  }
}

/** One letter for each byte, so a place in the text is a place in the file. */
export function latin(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes);
}

const EMPTY: Dict = { kind: "dict", entries: new Map() };

/** A whole file. Any value can also be a number of an object that has it, and `get` and `follow` see to that. */
export class PdfFile {
  /** `order` is how far into the file it is. What was saved later counts. */
  private readonly objects = new Map<number, { value: Value; order: number }>();
  private readonly unpacked = new Map<Stream, Bytes>();
  private readonly whole: string;
  private readonly heads: Dict[] = [];

  private constructor(
    private readonly bytes: Bytes,
    private readonly unpacker: Unpacker,
  ) {
    this.whole = latin(bytes);
  }

  static async open(bytes: Bytes, unpacker: Unpacker): Promise<PdfFile> {
    const file = new PdfFile(bytes, unpacker);
    file.readObjects();
    file.readTrailers();
    if (file.heads.some(({ entries }) => file.follow(entries.get("Encrypt")) !== null)) throw new DocumentError("It is locked with a password or against copying.");
    await file.readPacked();
    return file;
  }

  /** Everything it has, for a file whose list of pages is broken. */
  dicts(): Dict[] {
    return [...this.objects.values()].flatMap(({ value }) => (is(value, "dict") ? [value] : []));
  }

  /** The start of everything, as the last program that saved it said. */
  get root(): Dict {
    const roots = this.heads.flatMap((head) => this.dict(head, "Root") ?? []);
    return roots.at(-1) ?? this.dicts().findLast((each) => this.nameIn(each, "Type") === "Catalog") ?? EMPTY;
  }

  follow(value: Value | undefined): Value {
    let found = value ?? null;
    for (let steps = 0; is(found, "ref"); steps += 1) {
      if (steps > MOST_NESTED) return null;
      found = this.objects.get(found.id)?.value ?? null;
    }
    return found;
  }

  get({ entries }: Dict, key: string): Value {
    return this.follow(entries.get(key));
  }

  dict(dict: Dict, key: string): Dict | undefined {
    const value = this.get(dict, key);
    return is(value, "dict") ? value : is(value, "stream") ? value.dict : undefined;
  }

  nameIn(dict: Dict, key: string): string | undefined {
    const value = this.get(dict, key);
    return is(value, "name") ? value.name : undefined;
  }

  numberIn(dict: Dict, key: string): number | undefined {
    const value = this.get(dict, key);
    return typeof value === "number" ? value : undefined;
  }

  listIn(dict: Dict, key: string): readonly Value[] {
    const value = this.get(dict, key);
    return Array.isArray(value) ? value : [];
  }

  /** The same for somebody who copies it. A page can name one part over and over, and each copy takes room, with the byte that goes between two. */
  async readToCopy(stream: Stream): Promise<Bytes> {
    const before = this.unpacked.get(stream);
    if (before) this.unpacker.take(before.length + 1);
    return before ?? this.read(stream);
  }

  /** What is in it, unpacked. */
  async read(stream: Stream): Promise<Bytes> {
    const before = this.unpacked.get(stream);
    if (before) return before;
    const filters = this.oneOrMore(stream.dict, "Filter").map((each) => (is(each, "name") ? each.name : ""));
    const settings = this.oneOrMore(stream.dict, "DecodeParms");
    let data = this.packedIn(stream);
    if (filters.length === 0) this.unpacker.take(data.length);
    for (const [index, filter] of filters.entries()) {
      const setting = settings[index];
      if (is(setting, "dict") && (this.numberIn(setting, "Predictor") ?? 1) > 1) throw new DocumentError("It is packed in a way ALM can’t open.");
      if (filter === "FlateDecode" || filter === "Fl") data = await this.inflate(data);
      else if (filter === "ASCIIHexDecode" || filter === "AHx") data = fromHex(data);
      else if (filter === "ASCII85Decode" || filter === "A85") data = from85(data, this.unpacker);
      else throw new DocumentError("It is packed in a way ALM can’t open.");
    }
    this.unpacked.set(stream, data);
    return data;
  }

  private oneOrMore(dict: Dict, key: string): Value[] {
    const value = this.get(dict, key);
    return (Array.isArray(value) ? value : value === null ? [] : [value]).map((each) => this.follow(each));
  }

  private async inflate(data: Bytes): Promise<Bytes> {
    // Some programs count the line break behind it too, and some leave out the two bytes that say how it is packed.
    const breaks = /[\r\n]*$/.exec(latin(data.subarray(-2)))?.[0].length ?? 0;
    const ways = [[data, "deflate"], [data.slice(0, data.length - breaks), "deflate"], [data, "deflate-raw"]] as const;
    let trouble: unknown;
    for (const [packed, format] of ways) {
      try {
        return await this.unpacker.inflate(packed, format);
      } catch (error) {
        if (error instanceof DocumentError) throw error;
        trouble ??= error;
      }
    }
    throw trouble;
  }

  private packedIn({ dict, at }: Stream): Bytes {
    const length = this.numberIn(dict, "Length");
    const isRight = length !== undefined && length >= 0 && this.endsAt(at + length);
    return this.bytes.slice(at, isRight ? at + length : this.endAfter(at));
  }

  private endsAt(at: number): boolean {
    return /^\s*endstream/.test(this.whole.slice(at, at + 20));
  }

  /** Without a length that is right it goes on to the word that ends it. The line break before that isn't part of it. */
  private endAfter(at: number): number {
    const found = this.whole.indexOf("endstream", at);
    const end = found < 0 ? this.whole.length : found;
    return end - (/\r?\n$|\r$/.exec(this.whole.slice(Math.max(at, end - 2), end))?.[0].length ?? 0);
  }

  private readObjects(): void {
    const start = /(\d{1,10})\s{1,9}\d{1,5}\s{1,9}obj\b/g;
    for (let found = start.exec(this.whole); found; found = start.exec(this.whole)) {
      const lexer = new Lexer(this.bytes, start.lastIndex);
      const value = lexer.next();
      if (value === undefined) return;
      const after = /^\s*stream(?:\r\n|\n|\r)/.exec(this.whole.slice(lexer.at, lexer.at + 40));
      const isStream = is(value, "dict") && after !== null;
      const at = lexer.at + (after?.[0].length ?? 0);
      const object: Value = isStream ? { kind: "stream", dict: value, at } : value;
      this.objects.set(Number(found[1]), { value: object, order: found.index });
      // What looks like an object inside a picture isn't one.
      const length = isStream ? value.entries.get("Length") : undefined;
      // It only ever goes on. With a length under zero it would come back here for good.
      start.lastIndex = !isStream ? lexer.at : typeof length === "number" && length >= 0 && this.endsAt(at + length) ? at + length : this.endAfter(at);
    }
  }

  private readTrailers(): void {
    for (const { index } of this.whole.matchAll(/\btrailer\b/g)) {
      const value = new Lexer(this.bytes, index + "trailer".length).next();
      if (is(value, "dict")) this.heads.push(value);
    }
    for (const { value } of this.objects.values()) if (is(value, "stream") && this.nameIn(value.dict, "Type") === "XRef") this.heads.push(value.dict);
  }

  /** Newer files pack most of their objects together. */
  private async readPacked(): Promise<void> {
    const packs = [...this.objects.values()].filter(({ value }) => is(value, "stream") && this.nameIn(value.dict, "Type") === "ObjStm");
    for (const { value: pack, order } of packs) {
      if (!is(pack, "stream")) continue;
      const data = await this.read(pack);
      const [count, first] = [this.numberIn(pack.dict, "N") ?? 0, this.numberIn(pack.dict, "First") ?? 0];
      const list = new Lexer(data);
      for (let index = 0; index < count; index += 1) {
        const [id, at] = [list.next(), list.next()];
        if (typeof id !== "number" || typeof at !== "number") break;
        const known = this.objects.get(id);
        if (known && known.order > order) continue;
        this.objects.set(id, { value: new Lexer(data, first + at).next() ?? null, order });
      }
    }
  }
}

function fromHex(data: Bytes): Bytes {
  const digits = latin(data).split(">")[0]?.replace(/[^0-9a-f]/gi, "") ?? "";
  return Uint8Array.from({ length: Math.ceil(digits.length / 2) }, (_, index) => Number.parseInt(digits.slice(index * 2, index * 2 + 2).padEnd(2, "0"), 16));
}

/** Five letters for each four bytes. A `z` is four zeros, so it unpacks to more than it is, and that counts before there is room made for it. */
function from85(data: Bytes, unpacker: Unpacker): Bytes {
  const letters = (latin(data).replace(/^\s*<~/, "").split("~")[0] ?? "").replace(/\s/g, "");
  let zeros = 0;
  for (let at = letters.indexOf("z"); at >= 0; at = letters.indexOf("z", at + 1)) zeros += 4;
  unpacker.take(zeros);
  const all = new Uint8Array(zeros + Math.ceil(((letters.length - zeros / 4) * 4) / 5));
  let end = 0;
  for (let at = 0; at < letters.length; ) {
    if (letters[at] === "z") {
      // They are zeros already.
      end += 4;
      at += 1;
      continue;
    }
    const five = letters.slice(at, at + 5);
    const value = [...five.padEnd(5, "u")].reduce((sum, letter) => sum * 85 + letter.charCodeAt(0) - 33, 0);
    for (let byte = 0; byte < five.length - 1; byte += 1) all[end++] = (value >>> (24 - byte * 8)) & 255;
    at += 5;
  }
  return all.subarray(0, end);
}
