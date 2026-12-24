import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { ffmpeg } from "../tool.ts";
import { rateText } from "../media/rate.ts";

/** A folder that goes away when the test file ends. */
export async function scratch(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "alm-engines-"));
  after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

const BITS = 12;

/** A clip whose every frame carries its own number as twelve black or white blocks. */
export async function numberedClip(
  path: string,
  { frames, fps = 24, width = 480, height = 270, tone = false, extra = [] }: { frames: number; fps?: number; width?: number; height?: number; tone?: boolean; extra?: string[] },
): Promise<string> {
  const seconds = (frames / fps).toFixed(6);
  const sound = tone ? ["-f", "lavfi", "-t", seconds, "-i", "sine=frequency=440:sample_rate=48000"] : [];
  await ffmpeg(
    [
      "-f", "rawvideo", "-pix_fmt", "gray", "-video_size", `${BITS}x1`, "-framerate", rateText(fps), "-i", "pipe:0", ...sound,
      "-vf", `scale=${width}:${height}:flags=neighbor,format=yuv420p`, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-bf", "2",
      ...(tone ? ["-c:a", "aac"] : []), ...extra, path,
    ],
    {
      feed: async (write) => {
        for (let frame = 0; frame < frames; frame++) {
          await write(Uint8Array.from({ length: BITS }, (_, bit) => ((frame >> bit) & 1 ? 235 : 16)));
        }
      },
    },
  );
  return path;
}

/** Reads the numbers back. The blocks must fill the picture. */
export async function readNumbers(path: string): Promise<number[]> {
  const raw = await ffmpeg(["-i", path, "-vf", `scale=${BITS * 4}:4:flags=area,format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", "-"]);
  const row = BITS * 4;
  const numbers: number[] = [];
  for (let at = 0; at < raw.length; at += row * 4) {
    let number = 0;
    for (let bit = 0; bit < BITS; bit++) if ((raw[at + row + bit * 4 + 2] ?? 0) > 125) number |= 1 << bit;
    numbers.push(number);
  }
  return numbers;
}

/** A JPEG that says which way up it is, as phones write them. */
export function withOrientation(jpeg: Buffer, orientation: number): Buffer {
  const exif = Buffer.from("ffe100224578696600004d4d002a00000008000101120003000000010000000000000000", "hex");
  exif.writeUInt16BE(orientation, 28);
  return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

/** A film with a cover picture as its first stream, as MP4s are that keep their details ahead of their tracks. */
export async function withCoverFirst(film: string, target: string): Promise<string> {
  const plain = `${target}.plain.mp4`;
  const cover = ["-f", "lavfi", "-i", "color=white:s=600x600:r=1:d=1"];
  await ffmpeg(["-i", film, ...cover, "-map", "0:v", "-map", "1:v", "-c:v:0", "copy", "-c:v:1", "png", "-disposition:v:1", "attached_pic", plain]);
  const file = await readFile(plain);
  const boxes = (from: number, to: number): { type: string; from: number; to: number }[] => {
    const found = [];
    for (let at = from; at < to; at += file.readUInt32BE(at)) found.push({ type: file.toString("latin1", at + 4, at + 8), from: at, to: at + file.readUInt32BE(at) });
    return found;
  };
  // Everything stays inside `moov`, which is last, so no address in the file changes.
  const moov = boxes(0, file.length).find(({ type }) => type === "moov");
  if (!moov) throw new Error("No moov.");
  const rank = (type: string): number => ["mvhd", "udta"].indexOf(type) + 1 || 3;
  const inside = boxes(moov.from + 8, moov.to).sort((a, b) => rank(a.type) - rank(b.type));
  await writeFile(target, Buffer.concat([file.subarray(0, moov.from + 8), ...inside.map((box) => file.subarray(box.from, box.to)), file.subarray(moov.to)]));
  return target;
}
