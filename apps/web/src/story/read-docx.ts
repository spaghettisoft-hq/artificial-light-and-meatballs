import { type Bytes, DocumentError, Unpacker } from "./unpack";

const MOST_BYTES = 20 * 1024 * 1024;

const END_OF_ZIP = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
/** The end of a ZIP can have a comment of this many bytes behind it. */
const LONGEST_COMMENT = 0xffff;
const OLD_OFFICE = 0xd0cf11e0;

/** The words of a Word document, a line for each paragraph. */
export async function readDocx(bytes: Bytes): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // A document with a password is wrapped in what Word used before `.docx`.
  if (bytes.length > 4 && view.getUint32(0) === OLD_OFFICE) throw new DocumentError("It has a password, or an older version of Word made it.");
  const entry = findBody(view, bytes);
  if (!entry) throw new DocumentError("It isn’t a Word document, or part of it is missing.");
  return wordsOf(new TextDecoder().decode(await unpack(view, bytes, entry)));
}

type Entry = { name: string; isLocked: boolean; method: number; packed: number; size: number; at: number };

function findBody(view: DataView, bytes: Bytes): Entry | undefined {
  const entries = entriesIn(view, bytes);
  // Word itself always writes the first one. Some programs number it.
  return entries.find(({ name }) => name === "word/document.xml") ?? entries.find(({ name }) => /^word\/document\d*\.xml$/.test(name));
}

function entriesIn(view: DataView, bytes: Bytes): Entry[] {
  let end = bytes.length - 22;
  const first = Math.max(0, end - LONGEST_COMMENT);
  while (end >= first && view.getUint32(end, true) !== END_OF_ZIP) end -= 1;
  if (end < first) return [];
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries: Entry[] = [];
  for (let index = 0; index < count && at + 46 <= bytes.length && view.getUint32(at, true) === ENTRY; index += 1) {
    const [name, extra, comment] = [28, 30, 32].map((field) => view.getUint16(at + field, true)) as [number, number, number];
    entries.push({
      name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name)),
      isLocked: (view.getUint16(at + 8, true) & 1) === 1,
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      at: view.getUint32(at + 42, true),
    });
    at += 46 + name + extra + comment;
  }
  return entries;
}

async function unpack(view: DataView, bytes: Bytes, { isLocked, method, packed, size, at }: Entry): Promise<Bytes> {
  if (isLocked) throw new DocumentError("It has a password.");
  if (at + 30 > bytes.length || view.getUint32(at, true) !== LOCAL) throw new DocumentError("Part of it is missing.");
  const unpacker = new Unpacker(MOST_BYTES);
  // The sizes here can be empty, so they come from the list at the end. What the names take can differ from there.
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  const inside = bytes.slice(start, start + packed);
  if (inside.length < packed) throw new DocumentError("Part of it is missing.");
  if (method === 0) {
    unpacker.take(inside.length);
    return inside;
  }
  if (method !== 8) throw new DocumentError("It is packed in a way ALM can’t open.");
  const whole = await unpacker.inflate(inside, "deflate-raw");
  if (whole.length !== size) throw new DocumentError("Part of it is missing.");
  return whole;
}

/** Text that is there twice, or that somebody took out while Word kept track of it. */
const LEFT_OUT = new Set(["Fallback", "del", "moveFrom", "instrText", "delText"]);
const CHARACTERS: Readonly<Record<string, string>> = { tab: "\t", ptab: "\t", br: "\n", cr: "\n", noBreakHyphen: "-" };
/** Programs for scripts put the space before these in their style, and not in an empty line. */
const STANDS_APART = /^(?:scene[\s_-]*heading|slug[\s_-]*line|action|character|transition)$/i;

function wordsOf(xml: string): string {
  // Word never writes one, and it can say how to make a few words into millions.
  if (/<!DOCTYPE/i.test(xml)) throw new DocumentError("It isn’t a Word document.");
  const page = new DOMParser().parseFromString(xml, "application/xml");
  if (page.getElementsByTagName("parsererror").length > 0) throw new DocumentError("Part of it is damaged.");
  const lines: string[] = [];
  for (const child of page.documentElement.children) read(child, lines, undefined);
  return lines.join("\n");
}

/** `line` is the paragraph it stands in. One can have another inside, such as in a text box, and that is a line of its own. */
function read(element: Element, lines: string[], line: { text: string } | undefined): void {
  const { localName } = element;
  if (LEFT_OUT.has(localName)) return;
  if (localName === "p") {
    const own = { text: "" };
    if (STANDS_APART.test(styleOf(element)) && lines.at(-1)?.trim()) lines.push("");
    const at = lines.length;
    for (const child of element.children) read(child, lines, own);
    lines.splice(at, 0, own.text);
    return;
  }
  // In what describes a paragraph, a tab is where one would stop.
  if (localName === "pPr" || localName === "rPr") return;
  if (line && localName === "t") line.text += element.textContent;
  else if (line && CHARACTERS[localName] !== undefined && element.parentElement?.localName === "r") line.text += isPageBreak(element) ? "" : CHARACTERS[localName];
  else for (const child of element.children) read(child, lines, line);
}

const attribute = (element: Element, name: string): string => [...element.attributes].find(({ localName }) => localName === name)?.value ?? "";
const isPageBreak = (element: Element): boolean => element.localName === "br" && ["page", "column"].includes(attribute(element, "type"));

function styleOf(paragraph: Element): string {
  const about = [...paragraph.children].find(({ localName }) => localName === "pPr");
  const style = [...(about?.children ?? [])].find(({ localName }) => localName === "pStyle");
  return style ? attribute(style, "val") : "";
}
