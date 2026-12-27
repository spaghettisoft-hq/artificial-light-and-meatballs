// Chance that comes out the same every time, on the graphics card and on the processor. Only whole numbers are mixed, so
// nothing depends on how somebody rounds.

const M = 16_777_216;

/** Three random whole numbers for three others: PCG3D, by Mark Jarzynski and Marc Olano. */
export function pcg3(x0: number, y0: number, z0: number, out: Uint32Array): void {
  let x = (Math.imul(x0, 1_664_525) + 1_013_904_223) | 0;
  let y = (Math.imul(y0, 1_664_525) + 1_013_904_223) | 0;
  let z = (Math.imul(z0, 1_664_525) + 1_013_904_223) | 0;
  x = (x + Math.imul(y, z)) | 0;
  y = (y + Math.imul(z, x)) | 0;
  z = (z + Math.imul(x, y)) | 0;
  x ^= x >>> 16;
  y ^= y >>> 16;
  z ^= z >>> 16;
  x = (x + Math.imul(y, z)) | 0;
  y = (y + Math.imul(z, x)) | 0;
  z = (z + Math.imul(x, y)) | 0;
  out[0] = x;
  out[1] = y;
  out[2] = z;
}

const three = new Uint32Array(3);
/** From 0 up to 1. */
export const share = (whole: number): number => (whole >>> 8) / M;

/** Three numbers from 0 up to 1. */
export function chance(x: number, y: number, z: number): [number, number, number] {
  pcg3(x, y, z, three);
  return [share(three[0] ?? 0), share(three[1] ?? 0), share(three[2] ?? 0)];
}

/** Grain: mostly near 0, never past 1. */
export function grainAt(x: number, y: number, seed: number, frame: number): number {
  pcg3(x + Math.imul(seed, 747_796_405), y + Math.imul(seed, 1_597_334_677), frame, three);
  return ((share(three[0] ?? 0) + share(three[1] ?? 0) + share(three[2] ?? 0)) * 2) / 3 - 1;
}

const corner = (x: number, y: number, z: number, seed: number): number => {
  pcg3((x + Math.imul(seed, 1_597_334_677)) | 0, (y + Math.imul(seed, 747_796_405)) | 0, z, three);
  return share(three[0] ?? 0);
};

function valueAt(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const ux = (x - ix) ** 2 * (3 - 2 * (x - ix));
  const uy = (y - iy) ** 2 * (3 - 2 * (y - iy));
  const uz = (z - iz) ** 2 * (3 - 2 * (z - iz));
  const side = (dz: number): number => {
    const top = corner(ix, iy, iz + dz, seed) * (1 - ux) + corner(ix + 1, iy, iz + dz, seed) * ux;
    const bottom = corner(ix, iy + 1, iz + dz, seed) * (1 - ux) + corner(ix + 1, iy + 1, iz + dz, seed) * ux;
    return top * (1 - uy) + bottom * uy;
  };
  return side(0) * (1 - uz) + side(1) * uz;
}

/** Clouds in clouds, from 0 to 1. */
export function cloudsAt(x: number, y: number, z: number, seed: number): number {
  let [sum, weight, size] = [0, 0.5, 1];
  for (let octave = 0; octave < 4; octave++) {
    sum += weight * valueAt(x * size, y * size, z * size, seed + octave);
    weight *= 0.5;
    size *= 2;
  }
  return sum / 0.9375;
}

/** The same in WGSL. */
export const NOISE_WGSL = /* wgsl */ `
fn pcg3(v0: vec3u) -> vec3u {
  var v = v0 * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v = v ^ (v >> vec3u(16u));
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
fn chance(v: vec3u) -> vec3f { return vec3f(pcg3(v) >> vec3u(8u)) / 16777216.0; }
fn grain_at(at: vec2u, seed: u32, frame: u32) -> f32 {
  let r = chance(vec3u(at.x + seed * 747796405u, at.y + seed * 1597334677u, frame));
  return (r.x + r.y + r.z) * 2.0 / 3.0 - 1.0;
}
fn corner(i: vec3i, seed: u32) -> f32 {
  return chance(vec3u(bitcast<u32>(i.x) + seed * 1597334677u, bitcast<u32>(i.y) + seed * 747796405u, bitcast<u32>(i.z))).x;
}
fn value_at(p: vec3f, seed: u32) -> f32 {
  let i = vec3i(floor(p));
  let f = p - floor(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = mix(mix(corner(i, seed), corner(i + vec3i(1, 0, 0), seed), u.x), mix(corner(i + vec3i(0, 1, 0), seed), corner(i + vec3i(1, 1, 0), seed), u.x), u.y);
  let b = mix(mix(corner(i + vec3i(0, 0, 1), seed), corner(i + vec3i(1, 0, 1), seed), u.x), mix(corner(i + vec3i(0, 1, 1), seed), corner(i + vec3i(1, 1, 1), seed), u.x), u.y);
  return mix(a, b, u.z);
}
fn clouds_at(p: vec3f, seed: u32) -> f32 {
  var sum = 0.0; var weight = 0.5; var size = 1.0;
  for (var octave = 0u; octave < 4u; octave++) {
    sum += weight * value_at(p * size, seed + octave);
    weight *= 0.5; size *= 2.0;
  }
  return sum / 0.9375;
}
`;
