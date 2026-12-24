/** What a WAV file holds, one array for each channel. */
export type Wav = { sampleRate: number; channels: Float32Array<ArrayBuffer>[] };

const PCM = 1;
const FLOAT = 3;
/** The real format is a few bytes further on. Common for 24 bits and more than two channels. */
const EXTENSIBLE = 0xfffe;

/**
 * Reads a plain WAV file. Scratch voices are WAV, so a rough cut needs no decoder. That
 * matters in WebKit, where decoding sound while videos load can freeze the page.
 * Returns undefined for anything else, which the browser can try instead.
 */
export function readWav(bytes: ArrayBuffer): Wav | undefined {
  const view = new DataView(bytes);
  if (bytes.byteLength < 44 || word(view, 0) !== "RIFF" || word(view, 8) !== "WAVE") return undefined;
  let format: { code: number; channels: number; sampleRate: number; bits: number } | undefined;
  for (let at = 12; at + 8 <= bytes.byteLength; ) {
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    if (word(view, at) === "fmt ") {
      const code = view.getUint16(start, true);
      format = {
        code: code === EXTENSIBLE && size >= 26 ? view.getUint16(start + 24, true) : code,
        channels: view.getUint16(start + 2, true),
        sampleRate: view.getUint32(start + 4, true),
        bits: view.getUint16(start + 14, true),
      };
    } else if (word(view, at) === "data" && format) {
      // A file written as a stream can claim more than it holds.
      const end = Math.min(bytes.byteLength, start + size);
      const read = reader(view, format.code, format.bits);
      if (!read || format.channels < 1 || format.sampleRate < 1) return undefined;
      return { sampleRate: format.sampleRate, channels: samples(start, end, format, read) };
    }
    at = start + size + (size % 2);
  }
  return undefined;
}

function samples(
  start: number,
  end: number,
  { channels, bits }: { channels: number; bits: number },
  read: (at: number) => number,
): Float32Array<ArrayBuffer>[] {
  const step = bits / 8;
  const length = Math.floor((end - start) / (step * channels));
  return Array.from({ length: channels }, (_, channel) => {
    const values = new Float32Array(length);
    for (let i = 0; i < length; i++) values[i] = read(start + (i * channels + channel) * step);
    return values;
  });
}

function reader(view: DataView, code: number, bits: number): ((at: number) => number) | undefined {
  if (code === FLOAT && bits === 32) return (at) => view.getFloat32(at, true);
  if (code !== PCM) return undefined;
  if (bits === 16) return (at) => view.getInt16(at, true) / 0x8000;
  if (bits === 24) return (at) => (view.getInt16(at + 1, true) * 256 + view.getUint8(at)) / 0x800000;
  if (bits === 32) return (at) => view.getInt32(at, true) / 0x80000000;
  return undefined;
}

function word(view: DataView, at: number): string {
  return String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
}
