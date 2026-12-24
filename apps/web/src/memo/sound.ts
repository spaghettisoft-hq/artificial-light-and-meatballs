/** How ALM stores what he says: one channel of whole numbers, 16 bits each. The listening model wants the same. */
export const RATE = 16_000;
export const SAMPLE_BYTES = 2;

/** How far each side of a sample the filter looks, in samples of the new rate. */
const REACH = 8;

/**
 * Brings a microphone's own rate, often 48,000, down to 16,000. It takes out what the new rate can't hold
 * first, or an "s" would come back as a whistle. Sound may arrive in pieces of any size.
 */
export class Resampler {
  /** Sound that the next piece still needs, starting at `from`. */
  private rest = new Float32Array(0);
  private from = 0;
  private made = 0;
  private readonly step: number;
  private readonly reach: number;

  constructor(rate: number) {
    this.step = rate / RATE;
    this.reach = Math.ceil(REACH * Math.max(1, this.step));
  }

  next(piece: Float32Array): Int16Array<ArrayBuffer> {
    const sound = new Float32Array(this.rest.length + piece.length);
    sound.set(this.rest);
    sound.set(piece, this.rest.length);
    const end = this.from + sound.length;
    const count = Math.max(0, Math.floor((end - 1 - this.reach) / this.step) - this.made + 1);
    const out = new Int16Array(count);
    for (let index = 0; index < count; index++) out[index] = this.at((this.made + index) * this.step, sound);
    this.made += count;
    const keep = Math.max(this.from, Math.floor(this.made * this.step) - this.reach);
    this.rest = sound.slice(keep - this.from);
    this.from = keep;
    return out;
  }

  private at(place: number, sound: Float32Array): number {
    // A little under half of the new rate, so the slope of the filter ends before it.
    const cutoff = Math.min(1, 1 / this.step) * 0.92;
    let sum = 0;
    let weights = 0;
    for (let index = Math.ceil(place - this.reach); index <= place + this.reach; index++) {
      const away = index - place;
      const weight = sinc(away * cutoff) * (0.5 + 0.5 * Math.cos((Math.PI * away) / (this.reach + 1)));
      sum += (sound[index - this.from] ?? 0) * weight;
      weights += weight;
    }
    return Math.round(Math.max(-1, Math.min(1, sum / weights)) * 32_767);
  }
}

const sinc = (x: number): number => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

/** How loud a piece is, from 0 to 1. */
export function loudness(samples: Int16Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length)) / 32_768;
}
