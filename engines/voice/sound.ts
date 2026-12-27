/** One channel of sound, from -1 to 1. */
export type Sound = { samples: Float32Array; rate: number };

const WINDOW_SECONDS = 0.01;
/** Quieter than this next to the loudest moment is silence. */
const SILENCE = 10 ** (-42 / 20);
/** A little air, so a soft first or last consonant survives. */
const LEAD_SECONDS = 0.02;
const TAIL_SECONDS = 0.06;
const EDGE_SECONDS = 0.004;
/** How loud a finished line is, all of it together, so characters match each other and a whisper in a line stays one. */
export const LINE_LUFS = -16;
/** The loudest a single sample gets. */
const PEAK = 10 ** (-1.5 / 20);
/** How far a peak may be held down for that. A line that needs more stays a little quieter instead. */
const MOST_HELD = 10 ** (6 / 20);
const BREATH_SECONDS = 0.16;

/** Cuts the silence from both ends. How loud it is stays as the model said it. */
export function trimSilence({ samples, rate }: Sound): Sound {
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
  const edge = Math.round(EDGE_SECONDS * rate);
  for (let index = 0; index < Math.min(edge, kept.length); index++) {
    const end = kept.length - 1 - index;
    kept[index] = (kept[index] ?? 0) * (index / edge);
    kept[end] = (kept[end] ?? 0) * (index / edge);
  }
  return { samples: kept, rate };
}

/**
 * Brings a whole line to `LINE_LUFS` with one gain, so everything in it stays as loud next to the rest as the model meant it. Only what
 * would then be cut off at the top is held down, for as long as it lasts.
 */
export function levelLine({ samples, rate }: Sound, target = LINE_LUFS): Sound {
  const lufs = loudnessOf({ samples, rate });
  if (lufs === -Infinity) return { samples, rate };
  // Holding the peaks down takes a little away. A second and a third look give it back.
  const peak = samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  const most = (PEAK / peak) * MOST_HELD;
  let gain = Math.min(most, 10 ** ((target - lufs) / 20));
  let level = holdPeaks(samples, gain, rate);
  for (let tries = 0; tries < 2; tries++) {
    const lost = target - loudnessOf({ samples: level, rate });
    if (lost < 0.1) break;
    gain = Math.min(most, gain * 10 ** (lost / 20));
    level = holdPeaks(samples, gain, rate);
  }
  return { samples: level, rate };
}

const HOLD_SECONDS = 0.005;
const RELEASE_SECONDS = 0.08;

/** The sound at this gain, turned down just around whatever would go over `PEAK`. */
function holdPeaks(samples: Float32Array, gain: number, rate: number): Float32Array {
  const out = samples.map((value) => value * gain);
  if (!out.some((value) => Math.abs(value) > PEAK)) return out;
  const ahead = Math.max(1, Math.round(HOLD_SECONDS * rate));
  const release = Math.exp(-1 / (RELEASE_SECONDS * rate));
  const wanted = out.map((value) => Math.min(1, PEAK / Math.max(PEAK, Math.abs(value))));
  // Down in a straight line that is there when the peak is, and slowly back up.
  const turn = new Float32Array(out.length);
  let now = 1;
  for (let at = 0; at < out.length; at++) turn[at] = now = Math.min(wanted[at] ?? 1, 1 - (1 - now) * release);
  now = 1;
  for (let at = out.length - 1; at >= 0; at--) {
    now = Math.min(turn[at] ?? 1, now + 1 / ahead);
    out[at] = (out[at] ?? 0) * now;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Loudness, by ITU-R BS.1770. A test holds it against FFmpeg's.
// ---------------------------------------------------------------------------------------------

const BLOCK_SECONDS = 0.4;
/** A block starts every quarter of one. */
const BLOCK_STEPS = 4;
const GATE_LUFS = -70;
const GATE_BELOW = 10;

type Biquad = readonly [b0: number, b1: number, b2: number, a1: number, a2: number];

/** The two filters that turn a level into what an ear makes of it, for any rate. */
function earFilters(rate: number): readonly [Biquad, Biquad] {
  const shelf = Math.tan((Math.PI * 1681.974450955533) / rate);
  const [high, band] = [10 ** (3.999843853973347 / 20), 10 ** ((3.999843853973347 / 20) * 0.4996667741545416)];
  const q = shelf / 0.7071752369554196;
  const a = 1 + q + shelf ** 2;
  const pass = Math.tan((Math.PI * 38.13547087602444) / rate);
  const p = pass / 0.5003270373238773;
  const c = 1 + p + pass ** 2;
  return [
    [(high + band * q + shelf ** 2) / a, (2 * (shelf ** 2 - high)) / a, (high - band * q + shelf ** 2) / a, (2 * (shelf ** 2 - 1)) / a, (1 - q + shelf ** 2) / a],
    [1, -2, 1, (2 * (pass ** 2 - 1)) / c, (1 - p + pass ** 2) / c],
  ];
}

function filtered(samples: Float32Array | Float64Array, [b0, b1, b2, a1, a2]: Biquad): Float64Array {
  const out = new Float64Array(samples.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let at = 0; at < samples.length; at++) {
    const x = samples[at] ?? 0;
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[at] = y;
    [x2, x1, y2, y1] = [x1, x, y1, y];
  }
  return out;
}

const toLufs = (power: number): number => -0.691 + 10 * Math.log10(power);

/** The loudness of a sound over all of its length, in LUFS. Pauses and near silence don't count. `-Infinity` when that is all there is. */
export function loudnessOf({ samples, rate }: Sound): number {
  const [shelf, pass] = earFilters(rate);
  const heard = filtered(filtered(samples, shelf), pass);
  const step = Math.round((rate * BLOCK_SECONDS) / BLOCK_STEPS);
  // Something shorter than a block is one block.
  const size = Math.min(step * BLOCK_STEPS, heard.length);
  const powers: number[] = [];
  for (let from = 0; size > 0 && from + size <= heard.length; from += step) {
    let sum = 0;
    for (let at = from; at < from + size; at++) sum += (heard[at] ?? 0) ** 2;
    powers.push(sum / size);
  }
  const mean = (all: readonly number[]): number => all.reduce((sum, one) => sum + one, 0) / all.length;
  const loud = powers.filter((power) => power > 0 && toLufs(power) > GATE_LUFS);
  if (loud.length === 0) return -Infinity;
  const gate = toLufs(mean(loud)) - GATE_BELOW;
  return toLufs(mean(loud.filter((power) => toLufs(power) > gate)));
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
