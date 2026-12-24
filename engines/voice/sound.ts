/** One channel of sound, from -1 to 1. */
export type Sound = { samples: Float32Array; rate: number };

const WINDOW_SECONDS = 0.01;
/** Quieter than this next to the loudest moment is silence. */
const SILENCE = 10 ** (-42 / 20);
/** A little air, so a soft first or last consonant survives. */
const LEAD_SECONDS = 0.02;
const TAIL_SECONDS = 0.06;
const EDGE_SECONDS = 0.004;
/** How loud speech sits, so characters match each other. */
const SPEECH_LEVEL = 10 ** (-20 / 20);
const PEAK = 10 ** (-1.5 / 20);
const BREATH_SECONDS = 0.16;

/** Cuts silence from both ends and brings the voice to a common level. */
export function cleanUp({ samples, rate }: Sound): Sound {
  const size = Math.round(rate * WINDOW_SECONDS);
  const levels: number[] = [];
  for (let at = 0; at < samples.length; at += size) levels.push(rms(samples.subarray(at, at + size)));
  const floor = levels.reduce((most, level) => Math.max(most, level), 0) * SILENCE;
  const first = levels.findIndex((level) => level > floor);
  if (first < 0) return { samples: new Float32Array(0), rate };
  const last = levels.findLastIndex((level) => level > floor);
  const from = Math.max(0, first * size - Math.round(LEAD_SECONDS * rate));
  const to = Math.min(samples.length, (last + 1) * size + Math.round(TAIL_SECONDS * rate));
  const kept = samples.slice(from, to);

  const voiced = levels.filter((level) => level > floor * 4);
  const loudness = Math.sqrt(voiced.reduce((sum, level) => sum + level * level, 0) / Math.max(1, voiced.length));
  const peak = kept.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  const gain = Math.min(SPEECH_LEVEL / loudness, PEAK / peak);
  const edge = Math.round(EDGE_SECONDS * rate);
  for (let index = 0; index < kept.length; index++) {
    const ramp = Math.min(1, index / edge, (kept.length - 1 - index) / edge);
    kept[index] = (kept[index] ?? 0) * gain * ramp;
  }
  return { samples: kept, rate };
}

/** Puts the parts of a long line back together with a breath between them. */
export function joinTakes(takes: readonly Sound[]): Sound {
  const [first] = takes;
  if (!first || takes.length === 1) return first ?? { samples: new Float32Array(0), rate: 24_000 };
  const breath = Math.round(BREATH_SECONDS * first.rate);
  const length = takes.reduce((sum, take) => sum + take.samples.length + breath, -breath);
  const samples = new Float32Array(length);
  let at = 0;
  for (const take of takes) {
    samples.set(take.samples, at);
    at += take.samples.length + breath;
  }
  return { samples, rate: first.rate };
}

/** A 16-bit WAV. It starts on its first sample in every browser, which AAC does not. */
export function toWav({ samples, rate }: Sound): Buffer {
  const file = Buffer.alloc(44 + samples.length * 2);
  file.write("RIFF", 0);
  file.writeUInt32LE(36 + samples.length * 2, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, index) => {
    file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32_767), 44 + index * 2);
  });
  return file;
}

/** Reads a 16-bit WAV with one channel, whatever else its writer put in it. */
export function fromWav(file: Buffer): Sound {
  let rate = 0;
  for (let at = 12; at + 8 <= file.length; ) {
    const [name, size, from] = [file.toString("latin1", at, at + 4), file.readUInt32LE(at + 4), at + 8];
    if (name === "fmt ") {
      const [kind, channels, bits] = [file.readUInt16LE(from), file.readUInt16LE(from + 2), file.readUInt16LE(from + 14)];
      // 0xfffe says that the details come later. With 16 bits they are the same.
      if (![1, 0xfffe].includes(kind) || channels !== 1 || bits !== 16) throw new Error("That WAV isn't 16-bit with one channel.");
      rate = file.readUInt32LE(from + 4);
    }
    if (name === "data" && rate > 0) {
      const length = Math.floor(Math.min(size, file.length - from) / 2);
      return { rate, samples: Float32Array.from({ length }, (_, n) => file.readInt16LE(from + n * 2) / 32_768) };
    }
    // A part of odd length is filled up to an even one.
    at = from + size + (size % 2);
  }
  throw new Error("That isn't a WAV with sound in it.");
}

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const value of samples) sum += value * value;
  return Math.sqrt(sum / Math.max(1, samples.length));
}
