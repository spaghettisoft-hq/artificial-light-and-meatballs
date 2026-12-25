#!/usr/bin/env node
// Makes the icons for Windows and Linux from the Mac's, `brand/icons/ALM-mac-1024.png`. Run it again when that one
// changes. It needs FFmpeg.
//
//   node apps/desktop/scripts/make-icons.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const icons = fileURLToPath(new URL("../../../brand/icons/", import.meta.url));

/** The Mac leaves a margin around the tile, and nobody else does. */
const TILE = "crop=824:824:100:100";

/** A square of `size` pixels. The colors are multiplied by the alpha meanwhile, or the clear corners would darken the edge. */
function shrink(size, ...output) {
  const filters = [TILE, "format=gbrap16le", "premultiply=inplace=1", `scale=${size}:${size}:flags=lanczos+accurate_rnd`, "unpremultiply=inplace=1"];
  const args = ["-v", "error", "-i", join(icons, "ALM-mac-1024.png"), "-map_metadata", "-1", "-vf", filters.join(), "-frames:v", "1", ...output, "-bitexact", "-"];
  return execFileSync("ffmpeg", args, { maxBuffer: 2 ** 26 });
}
const png = (size) => shrink(size, "-pix_fmt", "rgba", "-c:v", "png", "-f", "image2pipe");

/** What Windows' own tools read at every size: 32-bit pixels from the bottom up, and then a mask that nobody uses. */
function bitmap(size) {
  const pixels = shrink(size, "-pix_fmt", "bgra", "-f", "rawvideo");
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8); // The picture and the mask.
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  const rows = Array.from({ length: size }, (_, row) => pixels.subarray(row * size * 4, (row + 1) * size * 4)).reverse();
  return Buffer.concat([head, ...rows, Buffer.alloc(Math.ceil(size / 32) * 4 * size)]);
}

function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let at = head.length;
  for (const [index, [size, image]] of images.entries()) {
    const entry = 6 + 16 * index;
    head.writeUInt8(size % 256, entry); // 0 stands for 256.
    head.writeUInt8(size % 256, entry + 1);
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(image.length, entry + 8);
    head.writeUInt32LE(at, entry + 12);
    at += image.length;
  }
  return Buffer.concat([head, ...images.map(([, image]) => image)]);
}

writeFileSync(join(icons, "ALM.ico"), ico([...[16, 32, 48, 64, 128].map((size) => [size, bitmap(size)]), [256, png(256)]]));
for (const [name, size] of [["32x32", 32], ["128x128", 128], ["256x256", 256]]) writeFileSync(join(icons, `${name}.png`), png(size));
