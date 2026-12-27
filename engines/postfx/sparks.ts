import type { FxNodeOf } from "../../apps/web/src/protocol/index.ts";
import { chance } from "./noise.ts";
import type { Size } from "./order.ts";

export const rgbOf = (hex: string): [number, number, number] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];

/**
 * Sparks at one moment, as light on nothing. Each is thrown up, slows, falls and goes out, and then begins somewhere else.
 * Where it is depends only on the time, so any frame can be made without those before it, and the same on every computer.
 */
export function drawSparks({ count, speed, color, seed, region = { x: 0, y: 0, w: 1, h: 1 } }: Omit<FxNodeOf<"sparks">, "id" | "input" | "type" | "glow">, seconds: number, { width, height }: Size): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const tint = rgbOf(color);
  const size = Math.max(0.7, height / 540);
  for (let spark = 0; spark < count; spark++) {
    const [lasts, offset, wobble] = chance(spark, seed, 1);
    const life = 0.7 + lasts * 1.3;
    const since = seconds + offset * life;
    const round = Math.floor(since / life);
    const age = since - round * life;
    const [start, throwUp, aside] = chance(spark, seed ^ 0x5bd1, round + 2);
    const [large, bright] = chance(spark, seed ^ 0x1b87, round + 2);
    const place = (at: number): [number, number] => {
      const moved = Math.max(0, at) * speed;
      const x = region.x + region.w * start + (aside - 0.5) * 0.25 * region.w * moved + Math.sin(moved * 5 + wobble * 6.28) * 0.012 * region.w * moved;
      const y = region.y + region.h * (0.98 - (0.45 + throwUp * 0.8) * moved + 0.32 * moved * moved);
      return [x * width, y * height];
    };
    const left = 1 - age / life;
    const strength = left ** 1.4 * (0.45 + 0.55 * bright) * Math.min(1, age * 20) * (0.8 + 0.2 * Math.sin(age * 40 + wobble * 50));
    const [from, to] = [place(age - 0.03), place(age)];
    // A quick one is a short line, as a camera sees it.
    const dabs = Math.min(32, 1 + Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / size));
    for (let dab = 0; dab < dabs; dab++) {
      const share = dabs === 1 ? 1 : dab / (dabs - 1);
      dot(out, { width, height }, from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share, size * (0.6 + large * 0.9), strength * (0.35 + 0.65 * share), tint);
    }
  }
  return out;
}

/** A soft dot, white in its middle. Light only adds up. */
function dot(out: Uint8Array, { width, height }: Size, x: number, y: number, radius: number, strength: number, tint: readonly number[]): void {
  const reach = radius * 2;
  for (let py = Math.max(0, Math.floor(y - reach)); py <= Math.min(height - 1, Math.ceil(y + reach)); py++) {
    for (let px = Math.max(0, Math.floor(x - reach)); px <= Math.min(width - 1, Math.ceil(x + reach)); px++) {
      const far = ((px + 0.5 - x) ** 2 + (py + 0.5 - y) ** 2) / (radius * radius);
      if (far > 4) continue;
      const light = strength * Math.exp(-far * 1.2);
      const at = (py * width + px) * 4;
      for (let part = 0; part < 3; part++) out[at + part] = Math.min(255, (out[at + part] ?? 0) + Math.round(255 * light * ((tint[part] ?? 1) * 0.7 + 0.3 * light)));
      out[at + 3] = 255;
    }
  }
}
