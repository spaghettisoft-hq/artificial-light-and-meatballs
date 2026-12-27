import type { Size } from "../order.ts";

/** One number for each pixel, 0 to 255. */
export type Gray = Size & { data: Float32Array };

/** Between pixels, from the four around it. Past an edge, the edge goes on. */
export function at({ width, height, data }: Gray, x: number, y: number): number {
  const cx = x < 0 ? 0 : x > width - 1 ? width - 1 : x;
  const cy = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  const x0 = Math.min(width - 2, Math.floor(cx));
  const y0 = Math.min(height - 2, Math.floor(cy));
  const [fx, fy, from] = [cx - x0, cy - y0, y0 * width + x0];
  return ((data[from] ?? 0) * (1 - fx) + (data[from + 1] ?? 0) * fx) * (1 - fy) + ((data[from + width] ?? 0) * (1 - fx) + (data[from + width + 1] ?? 0) * fx) * fy;
}

/** Half as large, from all four pixels of each. */
function half({ width, height, data }: Gray): Gray {
  const [w, h] = [width >> 1, height >> 1];
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const from = y * 2 * width + x * 2;
      out[y * w + x] = ((data[from] ?? 0) + (data[from + 1] ?? 0) + (data[from + width] ?? 0) + (data[from + width + 1] ?? 0)) / 4;
    }
  }
  return { width: w, height: h, data: out };
}

const SMALLEST = 24;

/** Small frames of a clip, three bytes for each pixel, all in memory. */
export class Frames {
  readonly size: Size;
  readonly count: number;
  private readonly rgb: Uint8Array;
  /** The last few that were asked for, each with its smaller copies. */
  private readonly kept = new Map<number, Gray[]>();

  constructor(size: Size, rgb: Uint8Array) {
    this.size = size;
    this.rgb = rgb;
    this.count = Math.floor(rgb.length / (size.width * size.height * 3));
  }

  /** How bright it is: as it is, half as large, and so on. */
  levels(index: number): Gray[] {
    const known = this.kept.get(index);
    if (known) {
      this.kept.delete(index);
      this.kept.set(index, known);
      return known;
    }
    const { width, height } = this.size;
    const data = new Float32Array(width * height);
    for (let pixel = 0, from = index * width * height * 3; pixel < data.length; pixel++, from += 3) data[pixel] = 0.2126 * (this.rgb[from] ?? 0) + 0.7152 * (this.rgb[from + 1] ?? 0) + 0.0722 * (this.rgb[from + 2] ?? 0);
    const levels: Gray[] = [{ width, height, data }];
    for (let last = levels[0]; last && levels.length < 4 && Math.min(last.width, last.height) >= SMALLEST * 2; last = levels.at(-1)) levels.push(half(last));
    this.kept.set(index, levels);
    const [oldest] = this.kept.keys();
    if (this.kept.size > 6 && oldest !== undefined) this.kept.delete(oldest);
    return levels;
  }

  gray(index: number): Gray {
    return this.levels(index)[0] ?? { width: 0, height: 0, data: new Float32Array() };
  }

  /** The color at a place, between pixels. */
  color(index: number, x: number, y: number, out: Float32Array, to: number): void {
    const { width, height } = this.size;
    const cx = Math.min(width - 1, Math.max(0, x));
    const cy = Math.min(height - 1, Math.max(0, y));
    const x0 = Math.min(width - 2, Math.floor(cx));
    const y0 = Math.min(height - 2, Math.floor(cy));
    const [fx, fy] = [cx - x0, cy - y0];
    const from = (index * width * height + y0 * width + x0) * 3;
    const row = width * 3;
    for (let part = 0; part < 3; part++) {
      const top = (this.rgb[from + part] ?? 0) * (1 - fx) + (this.rgb[from + part + 3] ?? 0) * fx;
      const bottom = (this.rgb[from + part + row] ?? 0) * (1 - fx) + (this.rgb[from + part + row + 3] ?? 0) * fx;
      out[to + part] = top * (1 - fy) + bottom * fy;
    }
  }
}
