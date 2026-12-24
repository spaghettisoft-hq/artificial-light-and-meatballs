import { open } from "node:fs/promises";
import { CantRead, ffmpeg, run, type RunOptions, ToolError } from "../tool.ts";
import { probe } from "./probe.ts";

const FRAME_BYTES = 8;

/**
 * Reads any file as two interleaved channels, a piece at a time, starting at the file's own zero. A
 * file without sound gives nothing.
 */
export async function readStereo(file: string, rate: number, take: (samples: Float32Array) => void, options?: RunOptions): Promise<void> {
  const { channels, hasSound } = await probe(file, options);
  if (!hasSound) return;
  // FFmpeg turns one channel down by 3 dB when it makes two. Browsers don't, so neither do we.
  const widen = channels === 1 ? ",pan=stereo|c0=c0|c1=c0" : "";
  let rest: Buffer = Buffer.alloc(0);
  await ffmpeg(["-i", file, "-map", "0:a:0", "-af", `aresample=${rate}:async=1:first_pts=0${widen}`, "-ac", "2", "-f", "f32le", "-"], {
    ...options,
    take(chunk) {
      const bytes = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
      const whole = bytes.length - (bytes.length % FRAME_BYTES);
      rest = bytes.subarray(whole);
      // Samples have to start at a multiple of four, and a piece of a pipe can start anywhere.
      take(new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + whole)));
    },
  });
}

/** The sound of a proxy in a file of its own. The packets are copied, so nothing about it changes. */
export async function copySound(proxy: string, target: string, options?: RunOptions): Promise<void> {
  await ffmpeg(["-i", proxy, "-map", "0:a:0", "-c", "copy", "-map_metadata", "-1", "-movflags", "+faststart", target], options);
}

/** An Apple sound file, which no browser plays and FFmpeg can't always open. */
export async function isCaf(path: string): Promise<boolean> {
  await using file = await open(path);
  const { buffer } = await file.read(Buffer.alloc(4), 0, 4, 0);
  return buffer.toString("latin1") === "caff";
}

/**
 * The same sound as an `.m4a`. macOS reads every kind of CAF, so there it opens the file. Elsewhere FFmpeg has to,
 * and which kinds it knows depends on its version. FFmpeg always writes the copy, because what macOS writes starts a
 * moment late in a browser.
 */
export async function convertCaf(source: string, target: string, { platform = process.platform, ...options }: RunOptions & { platform?: NodeJS.Platform } = {}): Promise<void> {
  const copy = (from: string): Promise<Buffer> =>
    ffmpeg(["-i", from, "-map", "0:a:0", "-map_metadata", "-1", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", target], options);
  if (platform === "darwin") {
    const plain = `${target}.wav`;
    await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI24", source, plain], options);
    await copy(plain);
    return;
  }
  try {
    await copy(source);
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    throw new CantRead("This computer can't open that CAF sound. Save it as a WAV, M4A or MP3 and add that file instead.", { cause: error });
  }
}
