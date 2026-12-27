// What is done to a picture, one step at a time. Each step is here twice: in WGSL for the graphics card, and in plain
// numbers for a computer without one. Both do the same sums, and `engines/test/postfx.test.ts` holds them against each other.
import { cloudsAt, grainAt, NOISE_WGSL } from "./noise.ts";
import { GRID } from "./track/artifacts.ts";

/** Four numbers for each pixel, red, green, blue and how solid it is, mostly from 0 to 1. */
export type Picture = { width: number; height: number; data: Float32Array };
type Field = "f32" | "u32" | "vec2f" | "vec3f" | "grid";
export type Values = Readonly<Record<string, number | readonly number[]>>;
type Get<F> = { [N in keyof F]: F[N] extends "f32" | "u32" ? number : readonly number[] };

type Kernel = {
  /** How many pictures it takes. */
  takes: number;
  fields: Readonly<Record<string, Field>>;
  /** The body of `fn kernel(uv: vec2f, at: vec2i) -> vec4f`. The pictures are `t0`, `t1` and so on, and the numbers are in `fx`. */
  wgsl: string;
  /** Sets the numbers up once, and then works out one pixel at a time into `out`. */
  cpu: (values: never, pictures: readonly Picture[], size: { width: number; height: number }) => (x: number, y: number, out: Float32Array, to: number) => void;
};

const kernel = <const F extends Readonly<Record<string, Field>>>(one: {
  takes: number;
  fields: F;
  wgsl: string;
  cpu: (values: Get<F>, pictures: readonly Picture[], size: { width: number; height: number }) => (x: number, y: number, out: Float32Array, to: number) => void;
}): Kernel => one;

const clamp = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
const smooth = (from: number, to: number, value: number): number => {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};
const lumaOf = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const NOTHING: Picture = { width: 1, height: 1, data: new Float32Array(4) };

const seen = new Float32Array(4);
/** Between pixels, as the graphics card does it. Past an edge, the edge goes on. */
function look({ width, height, data }: Picture, u: number, v: number, out: Float32Array = seen): Float32Array {
  const x = Math.min(width - 1, Math.max(0, u * width - 0.5));
  const y = Math.min(height - 1, Math.max(0, v * height - 0.5));
  // Asked for millions of times, so nothing here makes a list.
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const right = x0 + 1 < width ? 4 : 0;
  const down = y0 + 1 < height ? width * 4 : 0;
  const from = (y0 * width + x0) * 4;
  for (let part = 0; part < 4; part++) {
    const top = (data[from + part] ?? 0) * (1 - fx) + (data[from + right + part] ?? 0) * fx;
    const bottom = (data[from + down + part] ?? 0) * (1 - fx) + (data[from + down + right + part] ?? 0) * fx;
    out[part] = top * (1 - fy) + bottom * fy;
  }
  return out;
}

const COMMON = /* wgsl */ `
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn see(t: texture_2d<f32>, uv: vec2f) -> vec4f { return textureSampleLevel(t, samp, uv, 0.0); }
/** 1 inside of a part of the picture, and softly less at its edges. */
fn inside(uv: vec2f, corner: vec2f, size: vec2f, soft: f32) -> f32 {
  let near = min(uv - corner, corner + size - uv);
  return smoothstep(0.0, soft, near.x) * smoothstep(0.0, soft, near.y);
}
fn to_chroma(c: vec3f) -> vec2f { let y = luma(c); return vec2f((c.b - y) / 1.8556, (c.r - y) / 1.5748); }
fn from_chroma(y: f32, c: vec2f) -> vec3f { return vec3f(y + 1.5748 * c.y, y - 0.187324 * c.x - 0.468124 * c.y, y + 1.8556 * c.x); }
`;

/** The same as `inside` above. */
const isInside = (u: number, v: number, [cx = 0, cy = 0]: readonly number[], [w = 1, h = 1]: readonly number[], soft: number): number =>
  smooth(0, soft, Math.min(u - cx, cx + w - u)) * smooth(0, soft, Math.min(v - cy, cy + h - v));

const chromaOf = (r: number, g: number, b: number): [number, number] => {
  const y = lumaOf(r, g, b);
  return [(b - y) / 1.8556, (r - y) / 1.5748];
};

/** The modes of a blend, by their numbers. */
export const MODES = ["normal", "add", "multiply", "screen"] as const;

export const KERNELS = {
  /** Smaller by a whole number of times, from every pixel. */
  down: kernel({
    takes: 1,
    fields: { step: "vec2f", taps: "u32" },
    wgsl: /* wgsl */ `
      var sum = vec4f(0.0);
      for (var y = 0u; y < fx.taps; y++) { for (var x = 0u; x < fx.taps; x++) {
        sum += see(t0, uv + (vec2f(f32(x), f32(y)) * 2.0 + 1.0 - f32(fx.taps)) * fx.step);
      } }
      return sum / f32(fx.taps * fx.taps);`,
    cpu: ({ step: [sx = 0, sy = 0], taps }, [from = NOTHING], { width, height }) => (x, y, out, to) => {
      for (let part = 0; part < 4; part++) out[to + part] = 0;
      for (let dy = 0; dy < taps; dy++) {
        for (let dx = 0; dx < taps; dx++) {
          const one = look(from, (x + 0.5) / width + (dx * 2 + 1 - taps) * sx, (y + 0.5) / height + (dy * 2 + 1 - taps) * sy);
          for (let part = 0; part < 4; part++) out[to + part] = (out[to + part] ?? 0) + (one[part] ?? 0) / (taps * taps);
        }
      }
    },
  }),

  blur: kernel({
    takes: 1,
    fields: { step: "vec2f", sigma: "f32" },
    wgsl: /* wgsl */ `
      let reach = i32(min(32.0, ceil(fx.sigma * 2.5)));
      var sum = vec4f(0.0); var total = 0.0;
      for (var i = -reach; i <= reach; i++) {
        let weight = exp(-f32(i * i) / (2.0 * fx.sigma * fx.sigma));
        sum += see(t0, uv + f32(i) * fx.step) * weight; total += weight;
      }
      return sum / total;`,
    cpu: ({ step: [sx = 0, sy = 0], sigma }, [from = NOTHING], { width, height }) => {
      const reach = Math.min(32, Math.ceil(sigma * 2.5));
      const weights = Float64Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
      const total = weights.reduce((sum, one) => sum + one, 0);
      return (x, y, out, to) => {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let i = -reach; i <= reach; i++) {
          const one = look(from, (x + 0.5) / width + i * sx, (y + 0.5) / height + i * sy);
          const weight = (weights[i + reach] ?? 0) / total;
          r += (one[0] ?? 0) * weight;
          g += (one[1] ?? 0) * weight;
          b += (one[2] ?? 0) * weight;
          a += (one[3] ?? 0) * weight;
        }
        out[to] = r;
        out[to + 1] = g;
        out[to + 2] = b;
        out[to + 3] = a;
      };
    },
  }),

  grade: kernel({
    takes: 1,
    fields: { exposure: "f32", contrast: "f32", saturation: "f32" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      let lit = pow(max(c.rgb, vec3f(0.0)), vec3f(2.2)) * exp2(fx.exposure);
      let flat = (pow(lit, vec3f(1.0 / 2.2)) - 0.5) * fx.contrast + 0.5;
      return vec4f(max(mix(vec3f(luma(flat)), flat, fx.saturation), vec3f(0.0)), c.a);`,
    cpu: ({ exposure, contrast, saturation }, [from = NOTHING], { width }) => {
      const gain = (2 ** exposure) ** (1 / 2.2);
      return (x, y, out, to) => {
        const at = (y * width + x) * 4;
        const r = (Math.max(0, from.data[at] ?? 0) * gain - 0.5) * contrast + 0.5;
        const g = (Math.max(0, from.data[at + 1] ?? 0) * gain - 0.5) * contrast + 0.5;
        const b = (Math.max(0, from.data[at + 2] ?? 0) * gain - 0.5) * contrast + 0.5;
        const light = lumaOf(r, g, b);
        out[to] = Math.max(0, light + (r - light) * saturation);
        out[to + 1] = Math.max(0, light + (g - light) * saturation);
        out[to + 2] = Math.max(0, light + (b - light) * saturation);
        out[to + 3] = from.data[at + 3] ?? 1;
      };
    },
  }),

  /** Only what is bright. */
  bright: kernel({
    takes: 1,
    fields: { threshold: "f32" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0).rgb;
      let y = luma(c);
      return vec4f(c * (max(y - fx.threshold, 0.0) / max(y, 0.0001)), 1.0);`,
    cpu: ({ threshold }, [from = NOTHING], { width }) => (x, y, out, to) => {
      const at = (y * width + x) * 4;
      const r = from.data[at] ?? 0;
      const g = from.data[at + 1] ?? 0;
      const b = from.data[at + 2] ?? 0;
      const light = lumaOf(r, g, b);
      const share = Math.max(light - threshold, 0) / Math.max(light, 0.0001);
      out[to] = r * share;
      out[to + 1] = g * share;
      out[to + 2] = b * share;
      out[to + 3] = 1;
    },
  }),

  bloom: kernel({
    takes: 3,
    fields: { amount: "f32", halation: "f32" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      let halo = see(t2, uv).rgb;
      let glow = see(t1, uv).rgb * fx.amount * 2.0 + luma(halo) * vec3f(1.0, 0.28, 0.08) * fx.halation * 3.0;
      return vec4f(1.0 - (1.0 - min(c.rgb, vec3f(1.0))) * exp(-max(glow, vec3f(0.0))) + max(c.rgb - 1.0, vec3f(0.0)), c.a);`,
    cpu: ({ amount, halation }, [from = NOTHING, glow = NOTHING, halo = NOTHING], { width, height }) => {
      const ring = [1, 0.28, 0.08];
      const near = new Float32Array(4);
      return (x, y, out, to) => {
        const at = (y * width + x) * 4;
        const [u, v] = [(x + 0.5) / width, (y + 0.5) / height];
        look(glow, u, v, near);
        const far = look(halo, u, v);
        const light = lumaOf(far[0] ?? 0, far[1] ?? 0, far[2] ?? 0);
        for (let part = 0; part < 3; part++) {
          const c = from.data[at + part] ?? 0;
          const more = Math.max(0, (near[part] ?? 0) * amount * 2 + light * (ring[part] ?? 0) * halation * 3);
          out[to + part] = 1 - (1 - Math.min(c, 1)) * Math.exp(-more) + Math.max(c - 1, 0);
        }
        out[to + 3] = from.data[at + 3] ?? 1;
      };
    },
  }),

  grain: kernel({
    takes: 1,
    fields: { amount: "f32", seed: "u32", frame: "u32" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      let y = clamp(luma(c.rgb), 0.0, 1.0);
      let speck = grain_at(vec2u(at), fx.seed, fx.frame) * fx.amount * 0.25 * (1.0 - 0.7 * abs(2.0 * y - 1.0));
      return vec4f(max(c.rgb + speck, vec3f(0.0)), c.a);`,
    cpu: ({ amount, seed, frame }, [from = NOTHING], { width }) => (x, y, out, to) => {
      const at = (y * width + x) * 4;
      const r = from.data[at] ?? 0;
      const g = from.data[at + 1] ?? 0;
      const b = from.data[at + 2] ?? 0;
      const speck = grainAt(x, y, seed, frame) * amount * 0.25 * (1 - 0.7 * Math.abs(2 * clamp(lumaOf(r, g, b)) - 1));
      out[to] = Math.max(0, r + speck);
      out[to + 1] = Math.max(0, g + speck);
      out[to + 2] = Math.max(0, b + speck);
      out[to + 3] = from.data[at + 3] ?? 1;
    },
  }),

  vignette: kernel({
    takes: 1,
    fields: { amount: "f32" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      return vec4f(c.rgb * max(1.0 - fx.amount * smoothstep(0.35, 1.0, length(uv - 0.5) * 1.41421356), 0.0), c.a);`,
    cpu: ({ amount }, [from = NOTHING], { width, height }) => (x, y, out, to) => {
      const at = (y * width + x) * 4;
      const less = Math.max(0, 1 - amount * smooth(0.35, 1, Math.hypot((x + 0.5) / width - 0.5, (y + 0.5) / height - 0.5) * Math.SQRT2));
      for (let part = 0; part < 3; part++) out[to + part] = (from.data[at + part] ?? 0) * less;
      out[to + 3] = from.data[at + 3] ?? 1;
    },
  }),

  blend: kernel({
    takes: 3,
    fields: { mode: "u32", amount: "f32", corner: "vec2f", area: "vec2f", soft: "f32" },
    wgsl: /* wgsl */ `
      let a = textureLoad(t0, at, 0);
      let b = textureLoad(t1, at, 0);
      let share = fx.amount * luma(see(t2, uv).rgb) * inside(uv, fx.corner, fx.area, fx.soft);
      var c = b.rgb;
      if (fx.mode == 1u) { c = a.rgb + b.rgb; } else if (fx.mode == 2u) { c = a.rgb * b.rgb; } else if (fx.mode == 3u) { c = 1.0 - (1.0 - a.rgb) * (1.0 - b.rgb); }
      return vec4f(mix(a.rgb, c, share * b.a), max(a.a, b.a * share));`,
    cpu: ({ mode, amount, corner, area, soft }, [from = NOTHING, over = NOTHING, mask = NOTHING], { width, height }) => (x, y, out, to) => {
      const at = (y * width + x) * 4;
      const [u, v] = [(x + 0.5) / width, (y + 0.5) / height];
      const where = look(mask, u, v);
      const solid = over.data[at + 3] ?? 1;
      const share = amount * lumaOf(where[0] ?? 0, where[1] ?? 0, where[2] ?? 0) * isInside(u, v, corner, area, soft);
      for (let part = 0; part < 3; part++) {
        const [a, b] = [from.data[at + part] ?? 0, over.data[at + part] ?? 0];
        const c = mode === 1 ? a + b : mode === 2 ? a * b : mode === 3 ? 1 - (1 - a) * (1 - b) : b;
        out[to + part] = a + (c - a) * share * solid;
      }
      out[to + 3] = Math.max(from.data[at + 3] ?? 1, solid * share);
    },
  }),

  /** Turns the color around and leaves the light as it is. */
  colorSwap: kernel({
    takes: 2,
    fields: { from_color: "vec3f", to_color: "vec3f", tolerance: "f32", softness: "f32" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      let y = luma(c.rgb);
      let p = to_chroma(c.rgb); let f = to_chroma(fx.from_color); let t = to_chroma(fx.to_color);
      let strong = length(p); let wanted = length(f);
      var far = 0.0;
      if (wanted > 0.02) { far = acos(clamp(dot(p, f) / max(strong * wanted, 0.000001), -1.0, 1.0)) / 3.14159265; } else { far = strong * 2.0; }
      var share = 1.0 - smoothstep(fx.tolerance, fx.tolerance + max(fx.softness, 0.001), far);
      if (wanted > 0.02) { share *= smoothstep(0.015, 0.05, strong); }
      share *= luma(see(t1, uv).rgb);
      var turned = t;
      if (wanted > 0.02) { let r = vec2f(dot(t, f), t.y * f.x - t.x * f.y) / (wanted * wanted); turned = vec2f(p.x * r.x - p.y * r.y, p.x * r.y + p.y * r.x); }
      let q = from_chroma(0.0, turned);
      let room = select((1.0 - y) / max(q, vec3f(0.000001)), y / max(-q, vec3f(0.000001)), q < vec3f(0.0));
      let fits = clamp(min(room.x, min(room.y, room.z)), 0.0, 1.0);
      return vec4f(mix(c.rgb, vec3f(y) + q * fits, share), c.a);`,
    cpu: ({ from_color: [fr = 0, fg = 0, fb = 0], to_color: [tr = 0, tg = 0, tb = 0], tolerance, softness }, [from = NOTHING, mask = NOTHING], { width, height }) => {
      const [fx, fy] = chromaOf(fr, fg, fb);
      const [tx, ty] = chromaOf(tr, tg, tb);
      const wanted = Math.hypot(fx, fy);
      const isColor = wanted > 0.02;
      const [rx, ry] = [(tx * fx + ty * fy) / (wanted * wanted), (ty * fx - tx * fy) / (wanted * wanted)];
      return (x, y, out, to) => {
        const at = (y * width + x) * 4;
        const r = from.data[at] ?? 0;
        const g = from.data[at + 1] ?? 0;
        const b = from.data[at + 2] ?? 0;
        const light = lumaOf(r, g, b);
        const px = (b - light) / 1.8556;
        const py = (r - light) / 1.5748;
        const strong = Math.hypot(px, py);
        const far = isColor ? Math.acos(Math.min(1, Math.max(-1, (px * fx + py * fy) / Math.max(strong * wanted, 0.000001)))) / Math.PI : strong * 2;
        const where = look(mask, (x + 0.5) / width, (y + 0.5) / height);
        const share = (1 - smooth(tolerance, tolerance + Math.max(softness, 0.001), far)) * (isColor ? smooth(0.015, 0.05, strong) : 1) * lumaOf(where[0] ?? 0, where[1] ?? 0, where[2] ?? 0);
        const cx = isColor ? px * rx - py * ry : tx;
        const cy = isColor ? px * ry + py * rx : ty;
        const qr = 1.5748 * cy;
        const qg = -0.187324 * cx - 0.468124 * cy;
        const qb = 1.8556 * cx;
        const room = (one: number): number => (one < 0 ? light / Math.max(-one, 0.000001) : (1 - light) / Math.max(one, 0.000001));
        const fits = clamp(Math.min(room(qr), room(qg), room(qb)));
        out[to] = r + (light + qr * fits - r) * share;
        out[to + 1] = g + (light + qg * fits - g) * share;
        out[to + 2] = b + (light + qb * fits - b) * share;
        out[to + 3] = from.data[at + 3] ?? 1;
      };
    },
  }),

  /** Clouds that drift up. They are soft, so a small picture of them is enough. */
  clouds: kernel({
    takes: 0,
    fields: { scale: "vec2f", time: "f32", seed: "u32" },
    wgsl: /* wgsl */ `
      let n = clouds_at(vec3f(uv.x * fx.scale.x, uv.y * fx.scale.y + fx.time * 0.35, fx.time * 0.25), fx.seed);
      return vec4f(n, n, n, 1.0);`,
    cpu: ({ scale: [sx = 1, sy = 1], time, seed }, _pictures, { width, height }) => (x, y, out, to) => {
      const n = cloudsAt(((x + 0.5) / width) * sx, ((y + 0.5) / height) * sy + time * 0.35, time * 0.25, seed);
      out.fill(n, to, to + 3);
      out[to + 3] = 1;
    },
  }),

  steam: kernel({
    takes: 4,
    fields: { amount: "f32", corner: "vec2f", area: "vec2f" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      let soft = see(t1, uv).rgb;
      let n = smoothstep(0.25, 0.75, see(t2, uv).r);
      let share = fx.amount * luma(see(t3, uv).rgb) * inside(uv, fx.corner, fx.area, 0.08);
      let steam = mix(soft, vec3f(luma(soft)), 0.35) + (n - 0.5) * 0.18;
      return vec4f(max(mix(c.rgb, steam, share * mix(0.55, 1.0, n)), vec3f(0.0)), c.a);`,
    cpu: ({ amount, corner, area }, [from = NOTHING, soft = NOTHING, clouds = NOTHING, mask = NOTHING], { width, height }) => (x, y, out, to) => {
      const at = (y * width + x) * 4;
      const [u, v] = [(x + 0.5) / width, (y + 0.5) / height];
      const where = look(mask, u, v);
      const share = amount * lumaOf(where[0] ?? 0, where[1] ?? 0, where[2] ?? 0) * isInside(u, v, corner, area, 0.08);
      const n = smooth(0.25, 0.75, look(clouds, u, v)[0] ?? 0);
      const near = look(soft, u, v);
      const light = lumaOf(near[0] ?? 0, near[1] ?? 0, near[2] ?? 0);
      for (let part = 0; part < 3; part++) {
        const c = from.data[at + part] ?? 0;
        const steam = (near[part] ?? 0) * 0.65 + light * 0.35 + (n - 0.5) * 0.18;
        out[to + part] = Math.max(0, c + (steam - c) * share * (0.55 + 0.45 * n));
      }
      out[to + 3] = from.data[at + 3] ?? 1;
    },
  }),

  /** Light on top of a picture: sharp, and the same light blurred around it. */
  light: kernel({
    takes: 3,
    fields: { glow: "f32" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      let more = textureLoad(t1, at, 0).rgb + see(t2, uv).rgb * fx.glow * 6.0;
      return vec4f(1.0 - (1.0 - min(c.rgb, vec3f(1.0))) * exp(-more * 1.6) + max(c.rgb - 1.0, vec3f(0.0)), c.a);`,
    cpu: ({ glow }, [from = NOTHING, sparks = NOTHING, soft = NOTHING], { width, height }) => (x, y, out, to) => {
      const at = (y * width + x) * 4;
      const near = look(soft, (x + 0.5) / width, (y + 0.5) / height);
      for (let part = 0; part < 3; part++) {
        const c = from.data[at + part] ?? 0;
        const more = (sparks.data[at + part] ?? 0) + (near[part] ?? 0) * glow * 6;
        out[to + part] = 1 - (1 - Math.min(c, 1)) * Math.exp(-more * 1.6) + Math.max(c - 1, 0);
      }
      out[to + 3] = from.data[at + 3] ?? 1;
    },
  }),

  /** A picture on something flat that moves. `home` goes from the picture to the thing, and `plate` has its light as the fourth number. */
  logo: kernel({
    takes: 3,
    fields: { home_a: "vec3f", home_b: "vec3f", home_c: "vec3f", size: "vec2f", blur: "f32", shading: "f32", grain: "f32", frame: "u32", plate: "grid", mesh: "grid" },
    wgsl: /* wgsl */ `
      let c = textureLoad(t0, at, 0);
      let first = home(uv);
      if (first.z <= 0.0 || any(first.xy < vec2f(-0.1)) || any(first.xy > vec2f(1.1))) { return c; }
      let bend = mesh_at(first.xy).xy;
      let q = home(uv - bend).xy;
      let foot = max(abs(home(uv - bend + vec2f(1.0 / fx.size.x, 0.0)).xy - q), abs(home(uv - bend + vec2f(0.0, 1.0 / fx.size.y)).xy - q));
      let edges = clamp(min(q, 1.0 - q) / max(foot, vec2f(0.000001)) + 0.5, vec2f(0.0), vec2f(1.0));
      let edge = edges.x * edges.y;
      if (edge <= 0.0) { return c; }
      let spread = sqrt(foot * foot * 0.2 + vec2f(fx.blur * fx.blur));
      var sum = vec4f(0.0); var total = 0.0;
      for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) {
        let weight = exp(-0.405 * f32(x * x + y * y));
        let one = see(t1, clamp(q + vec2f(f32(x), f32(y)) * 0.9 * spread, vec2f(0.0), vec2f(1.0)));
        sum += vec4f(one.rgb * one.a, one.a) * weight; total += weight;
      } }
      let art = vec4f(sum.rgb / max(sum.a, 0.000001), sum.a / total);
      let under = plate_at(q);
      var made = mix(under.rgb, art.rgb * mix(1.0, under.a, fx.shading), art.a);
      made += grain_at(vec2u(at), 977u, fx.frame) * fx.grain * 3.0;
      return vec4f(max(mix(c.rgb, made, edge * see(t2, q).r), vec3f(0.0)), c.a);`,
    cpu: ({ home_a: a, home_b: b, home_c: c, size: [width = 1, height = 1], blur, shading, grain, frame, plate, mesh }, [from = NOTHING, art = NOTHING, matte = NOTHING]) => {
      const row = (one: readonly number[], u: number, v: number): number => (one[0] ?? 0) * u + (one[1] ?? 0) * v + (one[2] ?? 0);
      const cell = new Float32Array(4);
      const under = new Float32Array(4);
      const sharp = new Float32Array(4);
      return (x, y, out, to) => {
        const at = (y * width + x) * 4;
        const keep = (): void => {
          for (let part = 0; part < 4; part++) out[to + part] = from.data[at + part] ?? 0;
        };
        const [u, v] = [(x + 0.5) / width, (y + 0.5) / height];
        const w = row(c, u, v);
        const [fu, fv] = [row(a, u, v) / w, row(b, u, v) / w];
        if (w <= 0 || fu < -0.1 || fv < -0.1 || fu > 1.1 || fv > 1.1) return keep();
        gridAt(mesh, fu, fv, cell);
        const [bu, bv] = [u - (cell[0] ?? 0), v - (cell[1] ?? 0)];
        const home = (hu: number, hv: number): [number, number] => {
          const hw = row(c, hu, hv);
          return [row(a, hu, hv) / hw, row(b, hu, hv) / hw];
        };
        const [qu, qv] = home(bu, bv);
        const [right, down] = [home(bu + 1 / width, bv), home(bu, bv + 1 / height)];
        const [footU, footV] = [Math.max(Math.abs(right[0] - qu), Math.abs(down[0] - qu)), Math.max(Math.abs(right[1] - qv), Math.abs(down[1] - qv))];
        const edge = clamp(Math.min(qu, 1 - qu) / Math.max(footU, 0.000001) + 0.5) * clamp(Math.min(qv, 1 - qv) / Math.max(footV, 0.000001) + 0.5);
        if (edge <= 0) return keep();
        const [spreadU, spreadV] = [Math.sqrt(footU * footU * 0.2 + blur * blur) * 0.9, Math.sqrt(footV * footV * 0.2 + blur * blur) * 0.9];
        let [r, g, bl, solid, total] = [0, 0, 0, 0, 0];
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const weight = Math.exp(-0.405 * (dx * dx + dy * dy));
            look(art, clamp(qu + dx * spreadU), clamp(qv + dy * spreadV), sharp);
            const one = (sharp[3] ?? 0) * weight;
            r += (sharp[0] ?? 0) * one;
            g += (sharp[1] ?? 0) * one;
            bl += (sharp[2] ?? 0) * one;
            solid += one;
            total += weight;
          }
        }
        gridAt(plate, qu, qv, under);
        const light = 1 + ((under[3] ?? 1) - 1) * shading;
        const speck = grainAt(x, y, 977, frame) * grain * 3;
        const visible = edge * (look(matte, qu, qv)[0] ?? 1);
        const share = solid / total;
        for (const [part, color] of [r, g, bl].entries()) {
          const made = (under[part] ?? 0) * (1 - share) + (color / Math.max(solid, 0.000001)) * light * share + speck;
          const old = from.data[at + part] ?? 0;
          out[to + part] = Math.max(0, old + (made - old) * visible);
        }
        out[to + 3] = from.data[at + 3] ?? 1;
      };
    },
  }),

  /** Before on one side of a line and after on the other. */
  wipe: kernel({
    takes: 2,
    fields: { line: "f32", thick: "f32" },
    wgsl: /* wgsl */ `
      let far = uv.x - fx.line;
      let c = select(textureLoad(t1, at, 0), textureLoad(t0, at, 0), far > 0.0);
      return select(c, vec4f(1.0), abs(far) < fx.thick);`,
    cpu: ({ line, thick }, [before = NOTHING, after = NOTHING], { width }) => (x, y, out, to) => {
      const at = (y * width + x) * 4;
      const far = (x + 0.5) / width - line;
      const from = far > 0 ? before : after;
      for (let part = 0; part < 4; part++) out[to + part] = Math.abs(far) < thick ? 1 : (from.data[at + part] ?? 1);
    },
  }),
} as const satisfies Record<string, Kernel>;
export type KernelName = keyof typeof KERNELS;

/** Between the places of a grid that has four numbers for each. */
function gridAt(grid: readonly number[], u: number, v: number, out: Float32Array): void {
  const [x, y] = [clamp(u) * (GRID - 1), clamp(v) * (GRID - 1)];
  const [x0, y0] = [Math.min(GRID - 2, Math.floor(x)), Math.min(GRID - 2, Math.floor(y))];
  const [fx, fy] = [x - x0, y - y0];
  const from = (y0 * GRID + x0) * 4;
  for (let part = 0; part < 4; part++) {
    const top = (grid[from + part] ?? 0) * (1 - fx) + (grid[from + 4 + part] ?? 0) * fx;
    const bottom = (grid[from + GRID * 4 + part] ?? 0) * (1 - fx) + (grid[from + GRID * 4 + 4 + part] ?? 0) * fx;
    out[part] = top * (1 - fy) + bottom * fy;
  }
}

const GRID_WGSL = (name: string): string => /* wgsl */ `
fn ${name}_at(uv: vec2f) -> vec4f {
  let p = clamp(uv, vec2f(0.0), vec2f(1.0)) * ${GRID - 1}.0;
  let i = min(vec2u(floor(p)), vec2u(${GRID - 2}u));
  let f = p - vec2f(i);
  let first = i.y * ${GRID}u + i.x;
  return mix(mix(fx.${name}[first], fx.${name}[first + 1u], f.x), mix(fx.${name}[first + ${GRID}u], fx.${name}[first + ${GRID + 1}u], f.x), f.y);
}
`;

/** A whole shader for the graphics card. */
export function wgslOf(name: KernelName): string {
  const { takes, fields, wgsl }: Kernel = KERNELS[name];
  const typeOf = (field: Field): string => (field === "grid" ? `array<vec4f, ${GRID * GRID}>` : field);
  const members = Object.entries(fields).map(([field, type]) => `  ${field}: ${typeOf(type)},`);
  const pictures = Array.from({ length: takes }, (_, index) => `@group(0) @binding(${index + 2}) var t${index}: texture_2d<f32>;`);
  return [
    `struct Fx {\n${members.join("\n")}\n}`,
    "@group(0) @binding(0) var<uniform> fx: Fx;",
    ...(takes > 0 ? ["@group(0) @binding(1) var samp: sampler;", ...pictures, COMMON] : []),
    NOISE_WGSL,
    ...Object.entries(fields).flatMap(([field, type]) => (type === "grid" ? [GRID_WGSL(field)] : [])),
    ...(name === "logo" ? ["fn home(uv: vec2f) -> vec3f { let p = vec3f(uv, 1.0); let w = dot(fx.home_c, p); return vec3f(dot(fx.home_a, p) / w, dot(fx.home_b, p) / w, w); }"] : []),
    `fn kernel(uv: vec2f, at: vec2i) -> vec4f {${wgsl}\n}`,
    "@fragment fn main(@builtin(position) place: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f { return kernel(uv, vec2i(floor(place.xy))); }",
  ].join("\n");
}
