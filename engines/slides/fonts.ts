import { readFile } from "node:fs/promises";

/** A typeface as PowerPoint knows it. `embed` is there when the file can travel with the slides. */
export type DeckFont = { family: string; name: string; embed?: Buffer };

/** The same three faces as in a film's look. */
export type DeckFonts = { head?: DeckFont; small?: DeckFont; read?: DeckFont };

type Tables = Map<string, Buffer>;

function tablesOf(font: Buffer): Tables | undefined {
  // Only TrueType outlines can be embedded. Anything else is asked for by its name.
  if (font.length < 12 || font.readUInt32BE(0) !== 0x00010000) return undefined;
  const tables: Tables = new Map();
  for (let at = 12, left = font.readUInt16BE(4); left > 0; left--, at += 16) {
    const start = font.readUInt32BE(at + 8);
    tables.set(font.toString("latin1", at, at + 4), font.subarray(start, start + font.readUInt32BE(at + 12)));
  }
  return tables;
}

/** The names in the file, by number: 1 is the family, 2 the style, 4 both, 5 the version. */
function namesOf(table: Buffer): Map<number, string> {
  const names = new Map<number, string>();
  const text = table.readUInt16BE(4);
  for (let at = 6, left = table.readUInt16BE(2); left > 0; left--, at += 12) {
    const [platform, language, id] = [table.readUInt16BE(at), table.readUInt16BE(at + 4), table.readUInt16BE(at + 6)];
    if (platform !== 3 || language !== 0x409) continue;
    const start = text + table.readUInt16BE(at + 10);
    names.set(id, Buffer.from(table.subarray(start, start + table.readUInt16BE(at + 8))).swap16().toString("utf16le"));
  }
  return names;
}

/**
 * Wraps a TrueType file the way PowerPoint keeps one inside a presentation (Embedded OpenType, not
 * compressed), so the slides look the same on a computer that doesn't have the font.
 */
function embedded(font: Buffer, tables: Tables, names: Map<number, string>): Buffer | undefined {
  const [head, os2] = [tables.get("head"), tables.get("OS/2")];
  if (!head || !os2 || os2.length < 64) return undefined;
  const fsType = os2.readUInt16BE(8);
  // The font says itself whether it may travel.
  if (fsType & 0x0002) return undefined;
  const start = Buffer.alloc(82);
  start.writeUInt32LE(font.length, 4);
  start.writeUInt32LE(0x00020001, 8);
  os2.copy(start, 16, 32, 42);
  start.writeUInt8(1, 26);
  start.writeUInt8(os2.readUInt16BE(62) & 1, 27);
  start.writeUInt32LE(os2.readUInt16BE(4), 28);
  start.writeUInt16LE(fsType, 32);
  start.writeUInt16LE(0x504c, 34);
  for (let part = 0; part < 4; part++) start.writeUInt32LE(os2.readUInt32BE(42 + part * 4), 36 + part * 4);
  if (os2.readUInt16BE(0) >= 1 && os2.length >= 86) for (let part = 0; part < 2; part++) start.writeUInt32LE(os2.readUInt32BE(78 + part * 4), 52 + part * 4);
  start.writeUInt32LE(head.readUInt32BE(8), 60);
  const parts: Buffer[] = [start];
  for (const id of [1, 2, 5, 4]) {
    const name = Buffer.from(names.get(id) ?? "", "utf16le");
    const size = Buffer.alloc(2);
    size.writeUInt16LE(name.length, 0);
    parts.push(size, name, Buffer.alloc(2));
  }
  // No address it is tied to.
  parts.push(Buffer.alloc(2), font);
  const whole = Buffer.concat(parts);
  whole.writeUInt32LE(whole.length, 0);
  return whole;
}

export async function readDeckFont(family: string, name: string, path: string): Promise<DeckFont> {
  const font = await readFile(path);
  const tables = tablesOf(font);
  const table = tables?.get("name");
  if (!tables || !table) return { family, name };
  const names = namesOf(table);
  const embed = embedded(font, tables, names);
  return { family, name: names.get(1) ?? name, ...(embed && { embed }) };
}
