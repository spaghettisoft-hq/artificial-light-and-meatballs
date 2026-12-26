// Smoke, exhaust, fire and magic. Every puff is a flat card with a soft round gradient that always looks at the camera, so
// nothing has an edge. Where each one is follows from the time alone.
import { Color, CustomBlending, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, OneFactor, OneMinusSrcAlphaFactor, PlaneGeometry, PointLight, ShaderMaterial } from "three";
import type { PrevisAsset } from "../../../apps/web/src/protocol/index.ts";
import { seeded } from "./random.ts";

type Effect = Extract<PrevisAsset["source"], { type: "particles" }>["effect"];
type Look = {
  count: number;
  /** In seconds. */
  life: number;
  /** Across a puff when it starts and when it ends, in meters. */
  size: readonly [number, number];
  /** Along the way it goes, at the start. Then it slows down. */
  speed: number;
  /** Straight up, or to where the thing faces. */
  goes: "up" | "ahead";
  rises: number;
  wide: number;
  drift: number;
  opacity: number;
  /** From its start to its end. */
  colors: readonly string[];
  isLight: boolean;
  /** How much of a cloud is in the gradient. */
  wisps: number;
};

const LOOKS: Record<Effect, Look> = {
  smoke: { count: 110, life: 4.2, size: [0.16, 1.05], speed: 0.62, goes: "up", rises: 0.12, wide: 0.05, drift: 0.32, opacity: 0.17, colors: ["#8d8f94", "#b9bbbf", "#d5d6d8"], isLight: false, wisps: 0.75 },
  exhaust: { count: 90, life: 2.1, size: [0.07, 0.72], speed: 1.9, goes: "ahead", rises: 0.2, wide: 0.025, drift: 0.2, opacity: 0.2, colors: ["#5c5e63", "#8b8d92", "#b4b6ba"], isLight: false, wisps: 0.7 },
  fire: { count: 90, life: 0.95, size: [0.34, 0.07], speed: 1.15, goes: "up", rises: 0.5, wide: 0.13, drift: 0.09, opacity: 0.42, colors: ["#fff1b8", "#ffb03a", "#ff5a14", "#8a1606"], isLight: true, wisps: 0.45 },
  magic: { count: 120, life: 2.6, size: [0.035, 0.14], speed: 0.5, goes: "up", rises: 0.1, wide: 0.42, drift: 0.16, opacity: 0.75, colors: ["#e9fbff", "#7fd6ff", "#a06bff", "#5a2bd6"], isLight: true, wisps: 0 },
};

const VERTEX = /* glsl */ `
  attribute vec4 place; // Where its middle is, and how large it is.
  attribute vec4 tint;
  attribute float spin;
  varying vec2 at;
  varying vec4 shade;
  varying float own;
  void main() {
    at = position.xy * 2.0;
    shade = tint;
    own = spin;
    vec4 seen = modelViewMatrix * vec4(place.xyz, 1.0);
    float grown = length(modelMatrix[1].xyz);
    float c = cos(spin), s = sin(spin);
    seen.xy += mat2(c, s, -s, c) * position.xy * place.w * grown;
    gl_Position = projectionMatrix * seen;
  }`;
const FRAGMENT = /* glsl */ `
  uniform float wisps;
  uniform float solid; // How much of what is behind it is hidden. Light hides less than smoke.
  varying vec2 at;
  varying vec4 shade;
  varying float own;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  void main() {
    float far = dot(at, at);
    if (far > 1.0) discard;
    float soft = exp(-3.2 * far) * (1.0 - far);
    vec2 p = at * 1.7 + own * 13.0;
    float cloud = noise(p) * 0.55 + noise(p * 2.1) * 0.3 + noise(p * 4.3) * 0.15;
    float alpha = shade.a * soft * mix(1.0, smoothstep(0.18, 0.85, cloud) * 1.5, wisps);
    gl_FragColor = vec4(shade.rgb, alpha);
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * alpha, alpha * solid);
  }`;

export type Particles = { root: Group; at: (seconds: number) => void };

export function makeParticles(effect: Effect, color?: string): Particles {
  const look = LOOKS[effect];
  const { count, life, size, wide, drift, opacity, isLight, wisps } = look;
  const colors = look.colors.map((one, index) => {
    const own = new Color(one);
    // His color takes over what is in the middle, and the ends stay as light and as dark as they are.
    return color === undefined ? own : own.lerp(new Color(color), isLight && index === 0 ? 0.35 : 0.85);
  });
  const next = seeded(effect.length * 7919);
  const puffs = Array.from({ length: count }, (_, index) => ({ born: index / count, way: next() * Math.PI * 2, far: Math.sqrt(next()), pace: 0.75 + next() * 0.5, spin: next() * Math.PI * 2, turn: (next() - 0.5) * 0.9, sway: next() * Math.PI * 2 }));
  const card = new PlaneGeometry(1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", card.getAttribute("position"));
  geometry.setIndex(card.getIndex());
  geometry.instanceCount = count;
  const [place, tint, spin] = [new InstancedBufferAttribute(new Float32Array(count * 4), 4), new InstancedBufferAttribute(new Float32Array(count * 4), 4), new InstancedBufferAttribute(new Float32Array(count), 1)];
  for (const each of [place, tint, spin]) each.setUsage(DynamicDrawUsage);
  geometry.setAttribute("place", place);
  geometry.setAttribute("tint", tint);
  geometry.setAttribute("spin", spin);
  const material = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { wisps: { value: wisps }, solid: { value: isLight ? 0.7 : 1 } }, transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor });
  const cloud = new Mesh(geometry, material);
  // The cards are placed by the shader, so nobody else knows where they are.
  cloud.frustumCulled = false;
  const root = new Group();
  root.add(cloud);
  const glow = isLight ? new PointLight(colors[1] ?? colors[0], 1, 6, 2) : undefined;
  if (glow) {
    glow.position.y = 0.35;
    root.add(glow);
  }
  const shade = new Color();
  return {
    root,
    at(seconds) {
      const drawn = puffs.map((puff) => ({ puff, age: (((seconds / life) * puff.pace + puff.born) % 1 + 1) % 1 })).sort((a, b) => b.age - a.age);
      drawn.forEach(({ puff, age }, index) => {
        const old = age * life;
        // It slows down as it goes, and wanders more and more.
        const gone = look.speed * life * 0.5 * (1 - (1 - age) ** 2) + look.rises * old * 0.4;
        const [side, around] = [wide * puff.far * (effect === "fire" ? 1 - age * 0.75 : 1 + age * 1.6), effect === "magic" ? puff.way + seconds * 1.7 : puff.way];
        const wander = drift * age;
        const x = Math.cos(around) * side + Math.sin(puff.sway + seconds * 0.9) * wander;
        const z = Math.sin(around) * side + Math.cos(puff.sway * 1.7 + seconds * 0.7) * wander;
        if (look.goes === "up") place.setXYZW(index, x, gone, z, 0);
        else place.setXYZW(index, x, z * 0.8 + look.rises * age * age * life, gone, 0);
        const large = size[0] + (size[1] - size[0]) * (effect === "fire" ? age ** 1.4 : Math.sqrt(age));
        const twinkle = effect === "magic" ? 0.45 + 0.55 * Math.sin(seconds * 7 + puff.sway * 5) ** 2 : 1;
        place.setW(index, large * (0.75 + puff.pace * 0.3) * (effect === "magic" ? 0.6 + twinkle * 0.6 : 1));
        const at = age * (colors.length - 1);
        shade.copy(colors[Math.floor(at)] ?? shade).lerp(colors[Math.min(colors.length - 1, Math.floor(at) + 1)] ?? shade, at - Math.floor(at));
        const seen = Math.min(1, age * (effect === "fire" ? 9 : 6)) * (1 - age) ** (effect === "fire" ? 0.8 : 1.3);
        tint.setXYZW(index, shade.r, shade.g, shade.b, opacity * seen * twinkle);
        spin.setX(index, puff.spin + puff.turn * old);
      });
      for (const each of [place, tint, spin]) each.needsUpdate = true;
      if (glow) glow.intensity = effect === "fire" ? 5 + Math.sin(seconds * 13) * 0.7 + Math.sin(seconds * 23.7) * 0.5 : 2.4 + Math.sin(seconds * 3) * 0.4;
    },
  };
}
