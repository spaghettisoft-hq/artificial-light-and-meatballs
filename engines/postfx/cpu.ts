import { KERNELS, type Picture } from "./kernels.ts";
import type { Pixels } from "./order.ts";
import { lastUses, type Plan, WHITE } from "./steps.ts";

/** Whoever works the steps out. `pictures` are those of the sources, and the art. */
export type Compositor = {
  draw: (plan: Plan, pictures: ReadonlyMap<string, Pixels>) => Promise<Uint8Array>;
  close: () => void;
};

function toPicture({ width, height, data: bytes }: Pixels): Picture {
  const data = new Float32Array(bytes.length);
  for (let at = 0; at < bytes.length; at++) data[at] = (bytes[at] ?? 0) / 255;
  return { width, height, data };
}

/** Without a graphics card: the same steps in plain numbers, and the same picture on every computer. Slower, and never with a shader of its own. */
export function cpuCompositor(): Compositor {
  const art = new Map<string, Picture>();
  return {
    async draw(plan, pictures) {
      const known = new Map<string, Picture>([[WHITE, { width: 1, height: 1, data: new Float32Array(4).fill(1) }]]);
      for (const [name, pixels] of plan.brought) known.set(name, toPicture(pixels));
      const uses = lastUses(plan);
      const find = (name: string): Picture => {
        const found = known.get(name) ?? art.get(name);
        const pixels = pictures.get(name);
        if (found) return found;
        if (!pixels) throw new Error(`There is no picture called ${name}.`);
        const picture = toPicture(pixels);
        // The art is the same in every frame.
        (name.startsWith("art/") ? art : known).set(name, picture);
        return picture;
      };
      for (const [index, step] of plan.steps.entries()) {
        if (step.does === "own") throw new Error("Only a graphics card runs a shader of its own.");
        const { width, height } = step;
        const data = new Float32Array(width * height * 4);
        const pixel = KERNELS[step.does].cpu(step.values as never, step.takes.map(find), { width, height });
        for (let y = 0, to = 0; y < height; y++) for (let x = 0; x < width; x++, to += 4) pixel(x, y, data, to);
        known.set(step.name, { width, height, data });
        for (const name of uses[index] ?? []) known.delete(name);
      }
      const { data } = find(plan.result);
      // Clamped, it also rounds the way the graphics card does.
      const out = new Uint8ClampedArray(data.length);
      for (let at = 0; at < data.length; at++) out[at] = (data[at] ?? 0) * 255;
      return new Uint8Array(out.buffer);
    },
    close: () => undefined,
  };
}
