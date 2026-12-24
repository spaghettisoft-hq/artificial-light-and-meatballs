import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";

/** Reads a ZIP the way a strict reader does: from its index, checking every sum. */
export async function unzip(path: string): Promise<Map<string, Buffer>> {
  const raw = await readFile(path);
  const end = raw.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  const files = new Map<string, Buffer>();
  let at = raw.readUInt32LE(end + 16);
  for (let left = raw.readUInt16LE(end + 10); left > 0; left--) {
    if (raw.readUInt32LE(at) !== 0x02014b50) throw new Error("The index is broken.");
    const [method, sum, packed, size] = [raw.readUInt16LE(at + 10), raw.readUInt32LE(at + 16), raw.readUInt32LE(at + 20), raw.readUInt32LE(at + 24)];
    const [name, extra, comment, start] = [raw.readUInt16LE(at + 28), raw.readUInt16LE(at + 30), raw.readUInt16LE(at + 32), raw.readUInt32LE(at + 42)];
    const body = start + 30 + raw.readUInt16LE(start + 26) + raw.readUInt16LE(start + 28);
    const data = raw.subarray(body, body + packed);
    const text = method === 8 ? inflateRawSync(data) : data;
    if (text.length !== size || crc32(text) !== sum) throw new Error("A file inside is damaged.");
    files.set(raw.toString("utf8", at + 46, at + 46 + name), text);
    at += 46 + name + extra + comment;
  }
  return files;
}

type Box = { x: number; y: number; width: number; height: number };
export type ReadSlide = {
  name: string;
  xml: string;
  picture: Box & { file: Buffer; crop: { l: number; r: number; t: number; b: number } };
  movie?: { name: string; start: number; end: number; plays: boolean };
  words: (Box & { text: string; lines: string[]; points: number; spacing: number; color: string; font: string; bold: boolean; align: string })[];
  notes: string[];
  after?: number;
};
export type ReadDeck = { files: Map<string, Buffer>; width: number; height: number; slides: ReadSlide[] };

const unescaped = (text: string): string => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
const all = (xml: string, pattern: RegExp): RegExpMatchArray[] => [...xml.matchAll(pattern)];
const one = (xml: string, pattern: RegExp): string | undefined => pattern.exec(xml)?.[1];

function boxOf(xml: string): Box {
  const [, x, y, width, height] = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/.exec(xml) ?? [];
  return { x: Number(x), y: Number(y), width: Number(width), height: Number(height) };
}

/** What a PowerPoint file says is on each slide, using nothing but the file. */
export async function readPptx(path: string): Promise<ReadDeck> {
  const files = await unzip(path);
  const text = (name: string): string => {
    const file = files.get(name);
    if (!file) throw new Error(`There is no ${name}.`);
    return file.toString("utf8");
  };
  const linksOf = (name: string): Map<string, { type: string; to: string }> => {
    const xml = text(posix.join(posix.dirname(name), "_rels", `${posix.basename(name)}.rels`));
    return new Map(all(xml, /Id="(\w+)" Type="([^"]+)" Target="([^"]+)"/g).map(([, id = "", type = "", to = ""]) => [id, { type, to: posix.join(posix.dirname(name), to) }]));
  };
  const deck = text("ppt/presentation.xml");
  const deckLinks = linksOf("ppt/presentation.xml");
  const slides = all(deck, /<p:sldId id="\d+" r:id="(\w+)"/g).map(([, id = ""]): ReadSlide => {
    const name = deckLinks.get(id)?.to ?? "";
    const xml = text(name);
    const links = linksOf(name);
    const notes = text([...links.values()].find(({ type }) => type.endsWith("/notesSlide"))?.to ?? "");
    const pic = one(xml, /(<p:pic>.*<\/p:pic>)/s) ?? "";
    const file = files.get(links.get(one(pic, /r:embed="(\w+)"\/>(?:<a:srcRect[^>]*>)?<a:stretch>/) ?? "")?.to ?? "");
    if (!file) throw new Error(`${name} has no picture.`);
    const crop = one(pic, /<a:srcRect ([^/]*)\/>/) ?? "";
    const side = (letter: string): number => Number(one(crop, new RegExp(`${letter}="(\\d+)"`)) ?? 0) / 100000;
    const movie = links.get(one(pic, /<a:videoFile r:link="(\w+)"/) ?? "")?.to;
    const after = one(xml, /advTm="(\d+)"/);
    return {
      name, xml,
      picture: { ...boxOf(pic), file, crop: { l: side("l"), r: side("r"), t: side("t"), b: side("b") } },
      ...(movie && {
        movie: { name: movie, start: Number(one(pic, /p14:trim[^>]* st="(\d+)"/) ?? 0), end: Number(one(pic, /p14:trim[^>]* end="(\d+)"/) ?? 0), plays: xml.includes('cmd="playFrom(0.0)"') },
      }),
      words: all(xml, /<p:sp>.*?<\/p:sp>/gs).map(([shape]) => {
        const lines = (one(shape, /<a:p>(.*)<\/a:p>/s) ?? "").split("<a:br>").map((line) => all(line, /<a:t>([^<]*)<\/a:t>/g).map(([, part = ""]) => unescaped(part)).join(""));
        return {
          ...boxOf(shape), lines, text: lines.join(" "),
          points: Number(one(shape, /sz="(\d+)"/)) / 100,
          spacing: Number(one(shape, /spcPts val="(\d+)"/)) / 100,
          color: one(shape, /srgbClr val="(\w+)"/) ?? "",
          font: one(shape, /typeface="([^"]+)"/) === "+mj-lt" ? "Impact" : "Arial",
          bold: shape.includes(' b="1"'),
          align: one(shape, /algn="(\w+)"/) ?? "l",
        };
      }),
      notes: all(notes, /<a:p>(.*?)<\/a:p>/gs).map(([, paragraph = ""]) => all(paragraph, /<a:t>([^<]*)<\/a:t>/g).map(([, part = ""]) => unescaped(part)).join("")),
      ...(after && { after: Number(after) }),
    };
  });
  const [, width, height] = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(deck) ?? [];
  return { files, width: Number(width), height: Number(height), slides };
}

const ALIGN: Record<string, string> = { l: "left", ctr: "center", r: "right" };
const escaped = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

/** Draws a slide as a page `width` pixels wide, from what the file says. */
export function htmlOf({ picture, words }: ReadSlide, deck: ReadDeck, width: number): string {
  const px = width / deck.width;
  const points = 12700 * px;
  const place = (box: Box): string => `position:absolute;left:${box.x * px}px;top:${box.y * px}px;width:${box.width * px}px;height:${box.height * px}px;`;
  const { l, r, t, b } = picture.crop;
  const type = picture.file[0] === 0x89 ? "png" : "jpeg";
  const image = `<div style="${place(picture)}overflow:hidden"><img src="data:image/${type};base64,${picture.file.toString("base64")}" style="position:absolute;width:${100 / (1 - l - r)}%;height:${100 / (1 - t - b)}%;left:${(-100 * l) / (1 - l - r)}%;top:${(-100 * t) / (1 - t - b)}%"></div>`;
  const text = words.map(
    (one) =>
      `<div style="${place(one)}display:grid;align-items:center;text-align:${ALIGN[one.align]};color:#${one.color};font:${one.bold ? "bold " : ""}${one.points * points}px/${one.spacing * points}px ${one.font}"><div>${one.lines.map(escaped).join("<br>")}</div></div>`,
  );
  return `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000;overflow:hidden">${image}${text.join("")}</body>`;
}
