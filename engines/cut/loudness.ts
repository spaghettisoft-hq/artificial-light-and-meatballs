import { ffmpeg, ffmpegReport, type RunOptions } from "../tool.ts";
import { SAMPLE_RATE } from "./mix.ts";

/** The loudest a true peak may be, with room for what AAC adds. */
export const PEAK_LIMIT_DB = -1.5;
/** Closer than this to the target, a finished mix is left exactly as it is. */
const CLOSE_ENOUGH_DB = 0.5;
/** Below this there is nothing to turn up but noise. */
const SILENT_LUFS = -60;

export type Loudness = { lufs: number; peakDb: number };

const RAW = ["-f", "f32le", "-ar", String(SAMPLE_RATE), "-ac", "2"];

export async function measureLoudness(sound: Float32Array, options: RunOptions = {}): Promise<Loudness> {
  const args = [...RAW, "-i", "pipe:0", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"];
  const report = await ffmpegReport(args, { ...options, feed: (write) => write(bytesOf(sound)) });
  const read = (pattern: RegExp): number => {
    const found = pattern.exec(report)?.[1];
    return found === undefined || found === "-inf" ? Number.NEGATIVE_INFINITY : Number(found);
  };
  return { lufs: read(/I:\s+(-?[\d.]+|-inf) LUFS/), peakDb: read(/Peak:\s+(-?[\d.]+|-inf) dBFS/) };
}

/** What to multiply a mix by to reach its target. Silence stays as it is. */
export async function loudnessGain(sound: Float32Array, targetLufs: number, options: RunOptions = {}): Promise<number> {
  const { lufs } = await measureLoudness(sound, options);
  return lufs < SILENT_LUFS ? 1 : 10 ** ((targetLufs - lufs) / 20);
}

/** Brings a mix to its target. Only a mix that would then be too hot goes through the limiter. */
export async function setLoudness(sound: Float32Array, targetLufs: number, options: RunOptions = {}): Promise<Float32Array> {
  const before = await measureLoudness(sound, options);
  if (before.lufs < SILENT_LUFS) return sound;
  let gainDb = targetLufs - before.lufs;
  const isClose = Math.abs(gainDb) <= CLOSE_ENOUGH_DB;
  if (isClose && before.peakDb <= PEAK_LIMIT_DB) return sound;
  if (isClose) gainDb = 0;
  if (before.peakDb + gainDb <= PEAK_LIMIT_DB) return turnUp(sound, gainDb);
  let limited = await limit(sound, gainDb, options);
  // Limiting takes some loudness away. One more pass gives it back.
  const lost = targetLufs - (await measureLoudness(limited, options)).lufs;
  if (!isClose && lost > CLOSE_ENOUGH_DB / 2) limited = await limit(sound, gainDb + lost, options);
  return limited;
}

function turnUp(sound: Float32Array, gainDb: number): Float32Array {
  const gain = 10 ** (gainDb / 20);
  return sound.map((value) => value * gain);
}

/** Works at four times the rate, so it sees the peaks between samples. */
async function limit(sound: Float32Array, gainDb: number, options: RunOptions): Promise<Float32Array> {
  const ceiling = 10 ** ((PEAK_LIMIT_DB - 0.1) / 20);
  const chain = [
    `volume=${gainDb.toFixed(3)}dB`,
    `aresample=${SAMPLE_RATE * 4}`,
    `alimiter=limit=${ceiling.toFixed(5)}:attack=5:release=60:level=0:latency=1`,
    `aresample=${SAMPLE_RATE}`,
  ].join(",");
  const raw = await ffmpeg([...RAW, "-i", "pipe:0", "-af", chain, ...RAW.slice(0, 2), "-"], {
    ...options,
    feed: (write) => write(bytesOf(sound)),
  });
  const limited = new Float32Array(sound.length);
  limited.set(new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 4)).subarray(0, sound.length));
  return limited;
}

export function bytesOf(sound: Float32Array): Uint8Array {
  return new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength);
}
