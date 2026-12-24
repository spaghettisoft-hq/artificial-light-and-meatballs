import type { Peaks } from "../../media/loudness";
import { readWav } from "./wav";


const PEAKS_PER_SECOND = 100;
const DECODE_RATE = 48_000;

type Entry = { buffer: AudioBuffer; bytes: number; used: number };

/**
 * Decoded sound, by URL. Files that are missing or have no sound decode to null and
 * play as silence. Old buffers go when the budget is full, their waveforms stay.
 */
export class BufferStore {
  onLoad: ((url: string) => void) | undefined;

  private readonly entries = new Map<string, Entry>();
  private readonly silent = new Set<string>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly waveforms = new Map<string, Peaks>();
  private readonly abort = new AbortController();
  private uses = 0;

  constructor(private readonly budgetBytes = 400e6) {}

  /** The buffer when it is ready. */
  get(url: string): AudioBuffer | undefined {
    const entry = this.entries.get(url);
    if (entry) entry.used = ++this.uses;
    return entry?.buffer;
  }

  peaks(url: string): Peaks | undefined {
    return this.waveforms.get(url);
  }

  /** True once there is nothing more to wait for, even if the answer is silence. */
  settled(url: string): boolean {
    return this.entries.has(url) || this.silent.has(url);
  }

  load(url: string): Promise<void> {
    if (this.settled(url) || this.abort.signal.aborted) return Promise.resolve();
    let job = this.loading.get(url);
    if (!job) {
      job = this.decode(url).finally(() => {
        this.loading.delete(url);
        if (!this.abort.signal.aborted) this.onLoad?.(url);
      });
      this.loading.set(url, job);
    }
    return job;
  }

  /** Reads a waveform the worker already measured, which is far cheaper than decoding. */
  async loadPeaks(url: string): Promise<void> {
    if (this.waveforms.has(url)) return;
    try {
      const response = await fetch(url, { signal: this.abort.signal });
      const { perSecond, values } = (await response.json()) as { perSecond: number; values: number[] };
      this.waveforms.set(url, { perSecond, values: Uint8Array.from(values) });
      this.onLoad?.(url);
    } catch {
      // The sound itself will be measured instead.
      if (!this.abort.signal.aborted) this.noPeaks.add(url);
    }
  }

  readonly noPeaks = new Set<string>();

  /** Lets go of the least recently used sound until the budget fits. */
  trim(keep: ReadonlySet<string>): void {
    let total = [...this.entries.values()].reduce((sum, entry) => sum + entry.bytes, 0);
    const oldest = [...this.entries].sort(([, a], [, b]) => a.used - b.used);
    for (const [url, entry] of oldest) {
      if (total <= this.budgetBytes) return;
      if (keep.has(url)) continue;
      this.entries.delete(url);
      total -= entry.bytes;
    }
  }

  dispose(): void {
    this.abort.abort();
    this.entries.clear();
    this.waveforms.clear();
  }

  private async decode(url: string): Promise<void> {
    try {
      const response = await fetch(url, { signal: this.abort.signal });
      if (!response.ok) throw new Error(`${response.status}`);
      const bytes = await response.arrayBuffer();
      const buffer = await decodeNext(bytes);
      const size = buffer.length * buffer.numberOfChannels * 4;
      this.entries.set(url, { buffer, bytes: size, used: ++this.uses });
      this.waveforms.set(url, measure(buffer));
    } catch {
      if (!this.abort.signal.aborted) this.silent.add(url);
    }
  }
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Turns a file into sound. WAV is read here. Anything else goes to the browser, one file at
 * a time for the whole page.
 *
 * WebKit 27.2 sometimes freezes a page for good when it decodes sound while videos load.
 * It happens with no ALM code at all, in up to 1 page in 100. Several decodes at once made
 * it far more likely, so there is never more than one.
 */
function decodeNext(bytes: ArrayBuffer): Promise<AudioBuffer> {
  const wav = readWav(bytes);
  const length = wav?.channels[0]?.length;
  if (wav && length) {
    const { sampleRate, channels } = wav;
    const buffer = new AudioBuffer({ length, numberOfChannels: channels.length, sampleRate });
    channels.forEach((samples, channel) => buffer.copyToChannel(samples, channel));
    return Promise.resolve(buffer);
  }
  // An offline context works before sound is unlocked.
  const turn = queue.then(() => new OfflineAudioContext(1, 1, DECODE_RATE).decodeAudioData(bytes));
  queue = turn.catch(() => undefined);
  return turn;
}

function measure(buffer: AudioBuffer): Peaks {
  const samples = buffer.getChannelData(0);
  const step = buffer.sampleRate / PEAKS_PER_SECOND;
  const values = new Uint8Array(Math.ceil(samples.length / step));
  for (let index = 0; index < values.length; index++) {
    let peak = 0;
    const end = Math.min(samples.length, Math.floor((index + 1) * step));
    // Every fourth sample is plenty for a drawing.
    for (let at = Math.floor(index * step); at < end; at += 4) {
      const value = Math.abs(samples[at] ?? 0);
      if (value > peak) peak = value;
    }
    values[index] = Math.min(255, Math.round(peak * 255));
  }
  return { perSecond: PEAKS_PER_SECOND, values };
}
