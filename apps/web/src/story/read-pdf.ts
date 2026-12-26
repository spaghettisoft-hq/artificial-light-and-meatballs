import { type Font, type Glyph, NO_FONT, openFont } from "./pdf-fonts";
import { type Dict, is, latin, Lexer, PdfFile, type Stream, type Value } from "./pdf-objects";
import { type Bytes, DocumentError, joinBytes, Unpacker } from "./unpack";

/*
 * A PDF has no words and no lines. It has letters and the places they go, so what is a space, a new line and a new
 * paragraph is read from how far apart they are.
 */

const MOST_BYTES = 64 * 1024 * 1024;
/** A drawing can be used in another one, and so on. These many of both are more than any page has. */
const MOST_STEPS = 5_000_000;
const MOST_INSIDE = 12;
/** As a part of all letters. More than that is a text with holes in it. */
const MOST_UNKNOWN = 0.05;

export async function readPdf(bytes: Bytes): Promise<string> {
  if (!latin(bytes.subarray(0, 1024)).includes("%PDF-")) throw new DocumentError("It isn’t a PDF.");
  const file = await PdfFile.open(bytes, new Unpacker(MOST_BYTES));
  const reader = new PageReader(file);
  for (const page of pagesOf(file)) await reader.page(page);
  const { letters, unknown } = reader.lines;
  if (letters === 0) throw new DocumentError("It has only pictures of its pages and no text, as a scan has.");
  if (unknown > letters * MOST_UNKNOWN) throw new DocumentError("It keeps its letters in a way that only a printer can follow.");
  return reader.lines.text();
}

const LINE_BREAK = Uint8Array.of(10);

type Page = { dict: Dict; resources: Dict | undefined };

function pagesOf(file: PdfFile): Page[] {
  const seen = new Set<Dict>();
  const found: Page[] = [];
  const walk = (dict: Dict, above: Dict | undefined): void => {
    if (seen.has(dict)) return;
    seen.add(dict);
    const resources = file.dict(dict, "Resources") ?? above;
    const kids = file.listIn(dict, "Kids");
    if (kids.length === 0 && file.nameIn(dict, "Type") !== "Pages") found.push({ dict, resources });
    for (const kid of kids) {
      const each = file.follow(kid);
      if (is(each, "dict")) walk(each, resources);
    }
  };
  const first = file.dict(file.root, "Pages");
  if (first) walk(first, undefined);
  if (found.length > 0) return found;
  return file.dicts().flatMap((dict) => (file.nameIn(dict, "Type") === "Page" ? [{ dict, resources: file.dict(dict, "Resources") }] : []));
}

type Matrix = readonly [number, number, number, number, number, number];
const SAME: Matrix = [1, 0, 0, 1, 0, 0];
/** First the one and then the other. */
const both = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];

const MOVES: ReadonlySet<string> = new Set(["BT", "Td", "TD", "Tm", "T*", "'", "\"", "cm", "Q", "Do"]);

/** What `q` keeps and `Q` brings back. */
type Look = { place: Matrix; font: Font; size: number; letterGap: number; wordGap: number; stretch: number; leading: number; rise: number };

class PageReader {
  readonly lines = new Lines();
  private readonly fonts = new Map<Dict, Font>();
  private steps = 0;

  constructor(private readonly file: PdfFile) {}

  async page({ dict, resources }: Page): Promise<void> {
    const contents = this.file.get(dict, "Contents");
    const parts: Bytes[] = [];
    for (const each of Array.isArray(contents) ? contents : [contents]) {
      const part = this.file.follow(each);
      // One word never goes on in the next part.
      if (is(part, "stream")) parts.push(await this.file.readToCopy(part), LINE_BREAK);
    }
    this.lines.startPage();
    await this.draw(joinBytes(parts), resources, SAME, 0);
  }

  private async draw(content: Bytes, resources: Dict | undefined, start: Matrix, depth: number): Promise<void> {
    const lexer = new Lexer(content);
    let look: Look = { place: start, font: NO_FONT, size: 1, letterGap: 0, wordGap: 0, stretch: 1, leading: 0, rise: 0 };
    const kept: Look[] = [];
    let line = SAME;
    let text = SAME;
    /** Nothing was moved since the last letter, except for the small steps between letters. */
    let goesOn = false;
    let given: Value[] = [];
    const number = (index: number): number => {
      const value = given[index];
      return typeof value === "number" ? value : 0;
    };
    const matrix = (): Matrix => [number(0), number(1), number(2), number(3), number(4), number(5)];
    const nextLine = (x: number, y: number) => {
      line = both([1, 0, 0, 1, x, y], line);
      text = line;
    };
    const move = (by: number) => {
      text = both([1, 0, 0, 1, by, 0], text);
    };
    const show = (value: Value | undefined) => {
      if (!is(value, "text")) return;
      const glyphs = look.font.read(value.bytes);
      const from = both(both([look.size * look.stretch, 0, 0, look.size, 0, look.rise], text), look.place);
      move(glyphs.reduce((sum, { width, isSpace }) => sum + (width * look.size + look.letterGap + (isSpace ? look.wordGap : 0)) * look.stretch, 0));
      const end = both(both([1, 0, 0, 1, 0, look.rise], text), look.place);
      this.lines.add(glyphs, from, { x: end[4], y: end[5] }, { hasWidths: look.font.hasWidths, goesOn });
      goesOn = true;
    };

    for (let value = lexer.next(); value !== undefined; value = lexer.next()) {
      if (++this.steps > MOST_STEPS) throw new DocumentError("It is too large for ALM to read.");
      if (!is(value, "word")) {
        given.push(value);
        continue;
      }
      if (MOVES.has(value.word)) goesOn = false;
      switch (value.word) {
        case "q":
          kept.push(look);
          break;
        case "Q":
          look = kept.pop() ?? look;
          break;
        case "cm":
          look = { ...look, place: both(matrix(), look.place) };
          break;
        case "BT":
          line = SAME;
          text = SAME;
          break;
        case "Tf": {
          const [name] = given;
          look = { ...look, font: await this.font(resources, is(name, "name") ? name.name : ""), size: number(1) };
          break;
        }
        case "Tc":
          look = { ...look, letterGap: number(0) };
          break;
        case "Tw":
          look = { ...look, wordGap: number(0) };
          break;
        case "Tz":
          look = { ...look, stretch: number(0) / 100 };
          break;
        case "TL":
          look = { ...look, leading: number(0) };
          break;
        case "Ts":
          look = { ...look, rise: number(0) };
          break;
        case "Td":
          nextLine(number(0), number(1));
          break;
        case "TD":
          look = { ...look, leading: -number(1) };
          nextLine(number(0), number(1));
          break;
        case "Tm":
          line = matrix();
          text = line;
          break;
        case "T*":
          nextLine(0, -look.leading);
          break;
        case "Tj":
          show(given[0]);
          break;
        case "'":
          nextLine(0, -look.leading);
          show(given[0]);
          break;
        case "\"":
          look = { ...look, wordGap: number(0), letterGap: number(1) };
          nextLine(0, -look.leading);
          show(given[2]);
          break;
        case "TJ":
          for (const each of Array.isArray(given[0]) ? given[0] : []) {
            if (typeof each === "number") move((-each / 1000) * look.size * look.stretch);
            else show(each);
          }
          break;
        case "Do": {
          const [name] = given;
          const thing = resources && is(name, "name") ? this.thing(resources, name.name) : undefined;
          if (!thing || depth >= MOST_INSIDE) break;
          const own = this.file.listIn(thing.dict, "Matrix").map((each) => this.file.follow(each)).filter((each) => typeof each === "number");
          const place = own.length === 6 ? (own as unknown as Matrix) : SAME;
          await this.draw(await this.file.read(thing), this.file.dict(thing.dict, "Resources") ?? resources, both(place, look.place), depth + 1);
          break;
        }
        case "ID":
          skipPicture(lexer, content);
          break;
      }
      given = [];
    }
  }

  private async font(resources: Dict | undefined, name: string): Promise<Font> {
    const fonts = resources && this.file.dict(resources, "Font");
    const dict = fonts && this.file.dict(fonts, name);
    if (!dict) return NO_FONT;
    const known = this.fonts.get(dict) ?? (await openFont(this.file, dict));
    this.fonts.set(dict, known);
    return known;
  }

  /** A drawing that is used here. A picture has no words. */
  private thing(resources: Dict, name: string): Stream | undefined {
    const all = this.file.dict(resources, "XObject");
    const thing = all && this.file.get(all, name);
    return is(thing, "stream") && this.file.nameIn(thing.dict, "Subtype") === "Form" ? thing : undefined;
  }
}

/** A small picture can stand right in the page. Its bytes mean nothing here. */
function skipPicture(lexer: Lexer, content: Uint8Array): void {
  const isSpace = (at: number) => content[at] === undefined || [0, 9, 10, 13, 32].includes(content[at]);
  let at = lexer.at + 1;
  while (at < content.length && !(content[at] === 69 && content[at + 1] === 73 && isSpace(at - 1) && isSpace(at + 2))) at += 1;
  lexer.at = at + 2;
}

type Point = { x: number; y: number };
/** `gap` is how far it is under the line before, as a part of how high its letters are. Undefined on top of a page. */
type Line = { text: string; gap: number | undefined };

/** A part of the height of a letter. The space of a tight line is a little wider. */
const SPACE = 0.17;
const SAME_LINE = 0.5;
/** Against the usual distance of two lines. */
const PARAGRAPH = 1.45;
const USUAL = 1.2;
/** Lines don't stand closer than their letters are high. */
const TIGHTEST = 0.9;
/** This part of all lines says what is usual. */
const ENOUGH = 0.05;
/** Fewer lines than this say nothing about it. */
const FEW_LINES = 5;
/** A word that is moved back by this much begins again somewhere else. */
const BACK = 1;

class Lines {
  letters = 0;
  unknown = 0;
  private readonly all: Line[] = [];
  private last: { end: Point; ahead: Point; size: number; hasWidths: boolean } | undefined;

  startPage(): void {
    this.last = undefined;
  }

  add(glyphs: readonly Glyph[], from: Matrix, end: Point, { hasWidths, goesOn }: { hasWidths: boolean; goesOn: boolean }): void {
    if (glyphs.length === 0) return;
    const text = glyphs.map((each) => each.text ?? "\ufffd").join("");
    this.letters += glyphs.filter((each) => each.text === undefined || each.text.trim() !== "").length;
    this.unknown += glyphs.filter((each) => each.text === undefined).length;
    const wide = Math.hypot(from[0], from[1]) || 1;
    const size = Math.hypot(from[2], from[3]) || 1;
    const ahead = { x: from[0] / wide, y: from[1] / wide };
    this.place(text, { x: from[4], y: from[5] }, ahead, size, goesOn);
    this.last = { end, ahead, size, hasWidths };
  }

  private place(text: string, start: Point, ahead: Point, size: number, goesOn: boolean): void {
    const { last } = this;
    const line = this.all.at(-1);
    if (!last || !line) {
      this.all.push({ text, gap: undefined });
      return;
    }
    const by = { x: start.x - last.end.x, y: start.y - last.end.y };
    const along = by.x * last.ahead.x + by.y * last.ahead.y;
    const down = by.x * last.ahead.y - by.y * last.ahead.x;
    const high = Math.max(size, last.size);
    const isTurned = ahead.x * last.ahead.x + ahead.y * last.ahead.y < 0.9;
    if (isTurned || Math.abs(down) > SAME_LINE * high || along < -BACK * high) {
      // Back up is another column or a box beside it.
      this.all.push({ text, gap: isTurned || down < 0 ? Number.POSITIVE_INFINITY : down / high });
      return;
    }
    // Without the widths nobody knows where the last word ended, only that this one was put somewhere else.
    const isApart = last.hasWidths || goesOn ? along > SPACE * high : Math.abs(along) > 0.001;
    const hasSpace = /\s$/.test(line.text) || /^\s/.test(text);
    line.text += isApart && !hasSpace && line.text !== "" ? ` ${text}` : text;
  }

  text(): string {
    const lines: Line[] = [];
    /** Some programs write an empty line as a space, and the next one is that much further down. */
    let empty = 0;
    for (const { text, gap } of this.all) {
      const isEmpty = text.trim() === "";
      if (!isEmpty) lines.push({ text: inOrder(text.trim()), gap: gap === undefined ? undefined : gap + empty });
      empty = isEmpty ? empty + (gap ?? 0) : 0;
    }
    const gaps = lines.flatMap(({ gap }) => (gap !== undefined && Number.isFinite(gap) && gap >= TIGHTEST ? [gap] : [])).toSorted((a, b) => a - b);
    // In a script most lines can be the first of a paragraph, so the usual distance is the smallest and not the most
    // common one. A few tight lines, such as a title over a text with double spacing, don't count.
    const small = gaps.find((gap) => gaps.filter((each) => each >= gap && each < gap * 1.1).length >= gaps.length * ENOUGH) ?? USUAL;
    const usual = gaps.length < FEW_LINES ? Math.min(USUAL, small) : small;
    return lines
      .map(({ text, gap }, index) => {
        if (index === 0) return text;
        const isApart = gap === undefined ? isOver(lines[index - 1]?.text ?? "") || !/\p{Ll}/u.test(text) : gap > usual * PARAGRAPH;
        return isApart ? `\n\n${text}` : `\n${text}`;
      })
      .join("");
  }
}

/** At the end of a page nobody can see whether the paragraph goes on, but a sentence that is over is a good sign. */
const isOver = (line: string): boolean => /[.!?…:)\]"”’—-]$/.test(line);

const RIGHT_TO_LEFT = "\\u0590-\\u08ff\\ufb1d-\\ufdff\\ufe70-\\ufefc";
const BACKWARD = new RegExp(`(?=\\p{L})[${RIGHT_TO_LEFT}]`, "gu");
const BACKWARDS = new RegExp(`[${RIGHT_TO_LEFT}]+(?:[^\\p{L}\\p{N}]+[${RIGHT_TO_LEFT}]+)*`, "gu");
const FORWARDS = new RegExp(`(?![${RIGHT_TO_LEFT}])[\\p{L}\\p{N}](?:[^${RIGHT_TO_LEFT}]*(?![${RIGHT_TO_LEFT}])[\\p{L}\\p{N}])?`, "gu");
const OTHER_SIDE: Readonly<Record<string, string>> = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<", "«": "»", "»": "«" };
const turned = (text: string): string => [...text].reverse().map((letter) => OTHER_SIDE[letter] ?? letter).join("");

/** A page has Hebrew and Arabic from left to right like everything else, so the words are turned back to how somebody reads them. */
function inOrder(line: string): string {
  const [back, all] = [BACKWARD, /\p{L}/gu].map((each) => line.match(each)?.length ?? 0) as [number, number];
  if (back === 0) return line;
  return back * 2 > all ? turned(line).replace(FORWARDS, turned) : line.replace(BACKWARDS, turned);
}
