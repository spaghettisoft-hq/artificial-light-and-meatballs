import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";

/** `captions` is what a WebVTT file holds. It is left out when nobody speaks. */
type Page = { title: string; width: number; height: number; captions?: string | undefined };

const escaped = (text: string): string => text.replace(/[&<>"]/g, (letter) => `&#${letter.charCodeAt(0)};`);

/**
 * One film on one page, for somebody without an account. It loads nothing from anywhere else and tells
 * nobody it was opened. The captions are in the page itself, because Chrome refuses a file of captions when
 * the page is opened from a disk.
 */
export function guestPage({ title, width, height, captions }: Page): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${escaped(title)}</title>
<style>
  html, body { height: 100%; margin: 0; background: #000; }
  body { display: grid; place-items: center; }
  video { display: block; width: min(100vw, 100dvh * ${width} / ${height}); aspect-ratio: ${width} / ${height}; background: #000; }
</style>
<video src="film.mp4" poster="poster.jpg" controls playsinline preload="metadata" aria-label="${escaped(title)}">${
    captions ? `\n  <track kind="captions" src="data:text/vtt;base64,${Buffer.from(captions).toString("base64")}" srclang="en" label="English">\n` : ""
  }</video>
</html>
`;
}

export type ZipEntry = { name: string } & ({ path: string } | { text: string });

/** Puts files into a ZIP without packing them, because films don't get smaller. */
export async function writeZip(target: string, entries: readonly ZipEntry[]): Promise<void> {
  const out = createWriteStream(target);
  const index: Buffer[] = [];
  let offset = 0;
  const parts = async function* (): AsyncGenerator<Buffer> {
    for (const entry of entries) {
      const { sum, size } = await measure(entry);
      const name = Buffer.from(entry.name);
      const local = header(0x04034b50, sum, size, name);
      yield local;
      if ("text" in entry) yield Buffer.from(entry.text);
      else yield* createReadStream(entry.path) as AsyncIterable<Buffer>;
      index.push(header(0x02014b50, sum, size, name, offset));
      offset += local.length + size;
    }
    const list = Buffer.concat(index);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(list.length, 12);
    end.writeUInt32LE(offset, 16);
    yield Buffer.concat([list, end]);
  };
  await pipeline(parts, out);
}

async function measure(entry: ZipEntry): Promise<{ sum: number; size: number }> {
  if ("text" in entry) {
    const bytes = Buffer.from(entry.text);
    return { sum: crc32(bytes), size: bytes.length };
  }
  let sum = 0;
  for await (const chunk of createReadStream(entry.path) as AsyncIterable<Buffer>) sum = crc32(chunk, sum);
  return { sum, size: (await stat(entry.path)).size };
}

/** The two headers of a file are the same fields, and the one in the list also says where the file is. */
function header(signature: number, sum: number, size: number, name: Buffer, offset?: number): Buffer {
  const isListed = offset !== undefined;
  const fixed = Buffer.alloc(isListed ? 46 : 30);
  fixed.writeUInt32LE(signature, 0);
  const at = isListed ? 6 : 4;
  if (isListed) fixed.writeUInt16LE(20, 4);
  fixed.writeUInt16LE(20, at);
  // The names are UTF-8, and nothing is packed. January 1, 1980 is the earliest day a ZIP knows.
  fixed.writeUInt16LE(0x0800, at + 2);
  fixed.writeUInt16LE(0x21, at + 8);
  fixed.writeUInt32LE(sum, at + 10);
  fixed.writeUInt32LE(size, at + 14);
  fixed.writeUInt32LE(size, at + 18);
  fixed.writeUInt16LE(name.length, at + 22);
  if (isListed) fixed.writeUInt32LE(offset, 42);
  return Buffer.concat([fixed, name]);
}

