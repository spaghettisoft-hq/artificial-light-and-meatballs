import { type Dict, is, Lexer, type PdfFile, type Value } from "./pdf-objects";

/** One letter on the page. `text` is undefined when the file doesn't say which one it is. */
export type Glyph = { text: string | undefined; width: number; isSpace: boolean };

export type Font = {
  /** Whether it says how wide its letters are. */
  hasWidths: boolean;
  read: (bytes: Uint8Array) => Glyph[];
};

/** About half as wide as high, for a letter nobody knows the width of. */
const SOME_WIDTH = 0.5;

/** For words in a font that isn't in the file. */
export const NO_FONT: Font = simple(() => undefined, winAnsi);

export async function openFont(file: PdfFile, font: Dict): Promise<Font> {
  const table = file.get(font, "ToUnicode");
  const letters = is(table, "stream") ? readTable(await file.read(table)) : undefined;
  return file.nameIn(font, "Subtype") === "Type0" ? composite(file, font, letters) : simple(widthsOf(file, font), encodingOf(file, font), letters);
}

type Widths = (code: number) => number | undefined;
type Letters = (code: number) => string | undefined;

function simple(widths: Widths, letterOf: Letters, table?: Table): Font {
  return {
    hasWidths: widths(-1) !== undefined,
    read: (bytes) => {
      // Some programs write plain UTF-16 here, with the mark in front that says so.
      if (!table && bytes[0] === 0xfe && bytes[1] === 0xff) return [...new TextDecoder("utf-16be").decode(bytes)].map((text) => ({ text, width: SOME_WIDTH, isSpace: text === " " }));
      return Array.from(bytes, (code) => ({ text: clean(table?.letters.get(code) ?? letterOf(code)), width: widths(code) ?? SOME_WIDTH, isSpace: code === 32 }));
    },
  };
}

/** A font with thousands of letters. Its codes are several bytes long, and only its table says what they are. */
function composite(file: PdfFile, font: Dict, table: Table | undefined): Font {
  const [first] = file.listIn(font, "DescendantFonts");
  const inside = file.follow(first);
  const widths = is(inside, "dict") ? wideWidths(file, inside) : () => undefined;
  const isPlain = /UCS2|UTF16/.test(file.nameIn(font, "Encoding") ?? "");
  const lengths = table && table.lengths.size > 0 ? [...table.lengths].toSorted((a, b) => a - b) : [2];
  return {
    hasWidths: widths(-1) !== undefined,
    read: (bytes) => {
      const glyphs: Glyph[] = [];
      for (let at = 0; at < bytes.length; ) {
        const codes = lengths.map((length) => ({ length, code: numberIn(bytes.subarray(at, at + length)) }));
        const { length, code } = codes.find((each) => table?.letters.has(each.code)) ?? codes.at(-1) ?? { length: 2, code: 0 };
        const text = table?.letters.get(code) ?? (isPlain ? String.fromCharCode(code) : undefined);
        glyphs.push({ text: clean(text), width: widths(code) ?? 1, isSpace: length === 1 && code === 32 });
        at += length;
      }
      return glyphs;
    },
  };
}

const numberIn = (bytes: Uint8Array): number => bytes.reduce((sum, byte) => sum * 256 + byte, 0);

/** Asked for -1, it says whether it knows any. */
function widthsOf(file: PdfFile, font: Dict): Widths {
  const all = file.listIn(font, "Widths").map((each) => file.follow(each));
  if (all.length === 0) return () => undefined;
  const first = file.numberIn(font, "FirstChar") ?? 0;
  const about = file.dict(font, "FontDescriptor");
  const missing = about ? (file.numberIn(about, "MissingWidth") ?? 0) : 0;
  // A font that is drawn in the file has a size of its own.
  const [own] = file.nameIn(font, "Subtype") === "Type3" ? file.listIn(font, "FontMatrix") : [];
  const scale = typeof own === "number" ? own : 0.001;
  return (code) => {
    const width = all[code - first];
    return (typeof width === "number" ? width : missing) * scale;
  };
}

/** `5 [500 600]` is the widths from 5 on, and `7 9 500` the same width from 7 to 9. */
function wideWidths(file: PdfFile, font: Dict): Widths {
  const usual = (file.numberIn(font, "DW") ?? 1000) / 1000;
  const all = file.listIn(font, "W").map((each) => file.follow(each));
  const known = new Map<number, number>();
  const ranges: { from: number; to: number; width: number }[] = [];
  for (let at = 0; at + 1 < all.length; ) {
    const [from, next, width] = [all[at], all[at + 1], all[at + 2]];
    if (typeof from === "number" && Array.isArray(next)) {
      for (const [index, each] of next.entries()) {
        const one = file.follow(each);
        if (typeof one === "number") known.set(from + index, one / 1000);
      }
      at += 2;
    } else {
      if (typeof from === "number" && typeof next === "number" && typeof width === "number") ranges.push({ from, to: next, width: width / 1000 });
      at += 3;
    }
  }
  return (code) => known.get(code) ?? ranges.find(({ from, to }) => code >= from && code <= to)?.width ?? usual;
}

type Table = { letters: ReadonlyMap<number, string>; lengths: ReadonlySet<number> };
/** Counts every code it goes through, also one that was there before. */
const MOST_IN_TABLE = 200_000;
/** In bytes. An empty code would never end, and past eight bytes a number can't be counted up by one. */
const LONGEST_CODE = 4;

function codeIn(value: Value | undefined): Uint8Array | undefined {
  return is(value, "text") && value.bytes.length > 0 && value.bytes.length <= LONGEST_CODE ? value.bytes : undefined;
}

/** The table that says which letters the codes of a font are, `ToUnicode`. */
function readTable(bytes: Uint8Array): Table {
  const lexer = new Lexer(bytes);
  const letters = new Map<number, string>();
  const lengths = new Set<number>();
  let said: Value[] = [];
  let left = MOST_IN_TABLE;
  const add = (from: Value | undefined, to: Value | undefined, are: Value | undefined) => {
    left -= addTo(letters, { from, to, are, most: left });
  };
  for (let value = lexer.next(); value !== undefined; value = lexer.next()) {
    if (!is(value, "word")) {
      said.push(value);
      continue;
    }
    if (value.word === "endcodespacerange") for (const each of said) lengths.add(codeIn(each)?.length ?? 0);
    if (value.word === "endbfchar") for (let at = 0; at + 1 < said.length; at += 2) add(said[at], said[at], said[at + 1]);
    if (value.word === "endbfrange") for (let at = 0; at + 2 < said.length; at += 3) add(said[at], said[at + 1], said[at + 2]);
    said = [];
  }
  lengths.delete(0);
  return { letters, lengths };
}

type Range = { from: Value | undefined; to: Value | undefined; are: Value | undefined; most: number };

/** Returns how many codes it went through, which is never more than `most`. */
function addTo(letters: Map<number, string>, { from, to, are, most }: Range): number {
  const [low, high] = [codeIn(from), codeIn(to)];
  if (!low || !high) return 0;
  const first = numberIn(low);
  const count = Math.max(0, Math.min(numberIn(high) - first + 1, most));
  const start = is(are, "text") ? are.bytes : undefined;
  for (let index = 0; index < count; index += 1) {
    const one = Array.isArray(are) ? are[index] : undefined;
    if (is(one, "text")) letters.set(first + index, utf16(one.bytes));
    else if (start) letters.set(first + index, utf16(start, index));
    else return index;
  }
  return count;
}

/** `plus` counts the last letter up, for a range. */
function utf16(bytes: Uint8Array, plus = 0): string {
  // One byte alone is that letter.
  const text = bytes.length === 1 ? String.fromCharCode(bytes[0] ?? 0) : new TextDecoder("utf-16be").decode(bytes);
  if (plus === 0) return text;
  const all = [...text];
  const last = all.pop()?.codePointAt(0) ?? 0;
  return all.join("") + String.fromCodePoint(Math.min(last + plus, 0x10ffff));
}

/** The names that aren't a letter with an accent, in the fonts of Adobe and TeX. */
const NAMES: Readonly<Record<string, string>> = {
  space: " ", nbspace: " ", exclam: "!", quotedbl: "\"", numbersign: "#", dollar: "$", percent: "%", ampersand: "&", quotesingle: "'", parenleft: "(", parenright: ")", asterisk: "*", plus: "+", comma: ",", hyphen: "-", minus: "−", period: ".", slash: "/",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", colon: ":", semicolon: ";", less: "<", equal: "=", greater: ">", question: "?", at: "@",
  bracketleft: "[", backslash: "\\", bracketright: "]", asciicircum: "^", underscore: "_", grave: "`", braceleft: "{", bar: "|", braceright: "}", asciitilde: "~",
  quoteleft: "‘", quoteright: "’", quotedblleft: "“", quotedblright: "”", quotesinglbase: "‚", quotedblbase: "„", guilsinglleft: "‹", guilsinglright: "›", guillemotleft: "«", guillemotright: "»",
  endash: "–", emdash: "—", ellipsis: "…", bullet: "•", periodcentered: "·", fi: "fi", fl: "fl", ff: "ff", ffi: "ffi", ffl: "ffl", exclamdown: "¡", questiondown: "¿",
  germandbls: "ß", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", oslash: "ø", Oslash: "Ø", dotlessi: "ı", lslash: "ł", Lslash: "Ł", eth: "ð", Eth: "Ð", thorn: "þ", Thorn: "Þ",
  Euro: "€", sterling: "£", cent: "¢", yen: "¥", section: "§", paragraph: "¶", degree: "°", copyright: "©", registered: "®", trademark: "™", multiply: "×", divide: "÷", onehalf: "½", onequarter: "¼", threequarters: "¾", dagger: "†", daggerdbl: "‡",
};
const ACCENTS: Readonly<Record<string, string>> = { grave: "\u0300", acute: "\u0301", circumflex: "\u0302", tilde: "\u0303", macron: "\u0304", breve: "\u0306", dotaccent: "\u0307", dieresis: "\u0308", ring: "\u030a", hungarumlaut: "\u030b", caron: "\u030c", cedilla: "\u0327", ogonek: "\u0328" };

/** "eacute" is é, and "uni00E9" and "u00E9" are too. What is behind a dot is only another drawing of the letter. */
function named(name: string): string | undefined {
  const bare = name.split(".")[0] ?? "";
  if (Object.hasOwn(NAMES, bare)) return NAMES[bare];
  if (/^[A-Za-z]$/.test(bare)) return bare;
  const number = /^(?:uni([0-9A-F]{4})|u([0-9A-F]{4,6}))$/.exec(bare);
  const point = Number.parseInt(number?.[1] ?? number?.[2] ?? "", 16);
  if (point <= 0x10ffff) return String.fromCodePoint(point);
  const [, letter = "", accent = ""] = /^([A-Za-z])([a-z]+)$/.exec(bare) ?? [];
  return Object.hasOwn(ACCENTS, accent) ? (letter + ACCENTS[accent]).normalize("NFC") : undefined;
}

/** Where the oldest fonts differ from Windows. */
const STANDARD: Readonly<Record<number, string>> = {
  0xa1: "¡", 0xa2: "¢", 0xa3: "£", 0xa4: "⁄", 0xa5: "¥", 0xa7: "§", 0xa9: "'", 0xaa: "“", 0xab: "«", 0xac: "‹", 0xad: "›", 0xae: "fi", 0xaf: "fl", 0xb1: "–", 0xb2: "†", 0xb3: "‡", 0xb4: "·", 0xb6: "¶", 0xb7: "•", 0xb8: "‚", 0xb9: "„", 0xba: "”", 0xbb: "»", 0xbc: "…", 0xbf: "¿", 0xd0: "—",
  0xe1: "Æ", 0xe8: "Ł", 0xe9: "Ø", 0xea: "Œ", 0xf1: "æ", 0xf5: "ı", 0xf8: "ł", 0xf9: "ø", 0xfa: "œ", 0xfb: "ß",
};

function winAnsi(code: number): string | undefined {
  // It has a hyphen here, where Windows has one that only shows at the end of a line.
  return code === 0xad ? "-" : code < 32 ? undefined : new TextDecoder("windows-1252").decode(Uint8Array.of(code));
}
const macRoman: Letters = (code) => (code < 32 ? undefined : new TextDecoder("macintosh").decode(Uint8Array.of(code)));
const standard: Letters = (code) => (code === 39 ? "’" : code === 96 ? "‘" : code < 127 ? winAnsi(code) : STANDARD[code]);
const ENCODINGS: Readonly<Record<string, Letters>> = { WinAnsiEncoding: winAnsi, MacRomanEncoding: macRoman, StandardEncoding: standard };

/** A font in the file can have an order of its own, where only these are safe to go by. A wrong letter is worse than none. */
const plain: Letters = (code) => (code < 127 ? winAnsi(code) : undefined);

function isInside(file: PdfFile, font: Dict): boolean {
  const about = file.dict(font, "FontDescriptor");
  return about !== undefined && ["FontFile", "FontFile2", "FontFile3"].some((key) => file.get(about, key) !== null);
}

function encodingOf(file: PdfFile, font: Dict): Letters {
  const own = file.dict(font, "Encoding");
  const base = ENCODINGS[(own ? file.nameIn(own, "BaseEncoding") : file.nameIn(font, "Encoding")) ?? ""] ?? (isInside(file, font) ? plain : winAnsi);
  if (!own) return base;
  const others = new Map<number, string | undefined>();
  let code = 0;
  for (const value of file.listIn(own, "Differences")) {
    const each = file.follow(value);
    if (typeof each === "number") code = each;
    else if (is(each, "name")) {
      others.set(code, named(each.name));
      code += 1;
    }
  }
  return (at) => (others.has(at) ? others.get(at) : base(at));
}

/** Letters that are only there to look good in print become the ones somebody typed. */
function clean(text: string | undefined): string | undefined {
  if (text === undefined || text === "\0" || text === "\ufffd") return undefined;
  const typed = text.replace(/[\ufb00-\ufb06\u2f00-\u2fd5]/g, (one) => one.normalize("NFKC")).replace(/\u00ad/g, "-").replace(/[\u00a0\t]/g, " ").replace(/\uf0b7/g, "•");
  // These places are for each font to fill as it likes.
  return /[\ue000-\uf8ff]/.test(typed) ? undefined : typed;
}
