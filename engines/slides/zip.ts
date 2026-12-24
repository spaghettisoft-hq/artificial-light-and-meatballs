import { open, readFile } from "node:fs/promises";
import { crc32, deflateRawSync } from "node:zlib";

/** One file inside. A path is copied as it is, because pictures and clips are small already. */
export type Entry = { name: string } & ({ text: string } | { path: string } | { data: Buffer });

/** Without the larger format, which PowerPoint reads and little else does, sizes are 32 bits. */
const MOST = 0xffffffff;
/** 1980-01-01, so the same slides make the same file. */
const DATE = 0x0021;

export class TooLarge extends Error {
  override name = "TooLarge";
}

/** Writes a ZIP, one file in memory at a time. */
export async function writeZip(target: string, entries: readonly Entry[]): Promise<void> {
  const file = await open(target, "w");
  try {
    const index: Buffer[] = [];
    let at = 0;
    const put = async (chunk: Uint8Array): Promise<void> => {
      await file.writeFile(chunk);
      at += chunk.length;
      if (at > MOST) throw new TooLarge("More than 4 GB doesn't fit in one file.");
    };
    for (const entry of entries) {
      const name = Buffer.from(entry.name, "utf8");
      const isText = "text" in entry;
      const raw = "text" in entry ? Buffer.from(entry.text, "utf8") : "data" in entry ? entry.data : await readFile(entry.path);
      const body = isText ? deflateRawSync(raw) : raw;
      const facts = Buffer.alloc(26);
      facts.writeUInt16LE(20, 0);
      facts.writeUInt16LE(0x0800, 2);
      facts.writeUInt16LE(isText ? 8 : 0, 4);
      facts.writeUInt16LE(DATE, 8);
      facts.writeUInt32LE(crc32(raw), 10);
      facts.writeUInt32LE(body.length, 14);
      facts.writeUInt32LE(raw.length, 18);
      facts.writeUInt16LE(name.length, 22);
      const place = Buffer.alloc(14);
      place.writeUInt32LE(at, 10);
      index.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), facts, place, name]));
      await put(Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), facts, name]));
      await put(body);
    }
    const start = at;
    const list = Buffer.concat(index);
    const end = Buffer.alloc(22);
    end.write("PK\x05\x06", 0, "latin1");
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(start, 16);
    await put(list);
    await put(end);
  } finally {
    await file.close();
  }
}
