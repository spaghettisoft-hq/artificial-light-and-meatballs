// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readWav } from "./wav";

function wav(bits: number, code: number, channels: number, write: (view: DataView, at: number) => number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(200));
  const text = (at: number, value: string): void =>
    [...value].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  text(0, "RIFF");
  text(8, "WAVE");
  // A chunk nobody asked for, with an odd size, comes first in many real files.
  text(12, "LIST");
  view.setUint32(16, 3, true);
  text(24, "fmt ");
  view.setUint32(28, 16, true);
  view.setUint16(32, code, true);
  view.setUint16(34, channels, true);
  view.setUint32(36, 24_000, true);
  view.setUint16(46, bits, true);
  text(48, "data");
  const size = write(view, 56);
  view.setUint32(52, size, true);
  return view.buffer.slice(0, 56 + size) as ArrayBuffer;
}

describe("reading WAV", () => {
  it("reads 16 bit stereo, skipping what it does not know", () => {
    const file = wav(16, 1, 2, (view, at) => {
      [16384, -32768, 0, 8192].forEach((value, i) => view.setInt16(at + i * 2, value, true));
      return 8;
    });
    const read = readWav(file);
    expect(read?.sampleRate).toBe(24_000);
    expect(read?.channels.map((one) => [...one])).toEqual([[0.5, 0], [-1, 0.25]]);
  });

  it("reads 24 bit and float", () => {
    const deep = wav(24, 1, 1, (view, at) => {
      [0, 0, 0x40, 0, 0, 0x80].forEach((value, i) => view.setUint8(at + i, value));
      return 6;
    });
    expect([...(readWav(deep)?.channels[0] ?? [])]).toEqual([0.5, -1]);
    const float = wav(32, 3, 1, (view, at) => {
      view.setFloat32(at, 0.25, true);
      return 4;
    });
    expect([...(readWav(float)?.channels[0] ?? [])]).toEqual([0.25]);
  });

  it("leaves anything else to the browser, and survives a file cut short", () => {
    expect(readWav(new ArrayBuffer(100))).toBeUndefined();
    expect(readWav(wav(4, 17, 1, () => 8))).toBeUndefined();
    const whole = wav(16, 1, 1, (view, at) => {
      view.setInt16(at, 16384, true);
      return 40;
    });
    expect(readWav(whole.slice(0, 60))?.channels[0]).toHaveLength(2);
  });
});
