// The page that draws a shot in rough 3D. Nothing here reads a clock or reaches the network: the plan says where
// everything is, and the number of a frame decides the rest.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { PrevisAsset, PrevisPass, PrevisRoom } from "../../../apps/web/src/protocol/index.ts";
import { SEAT } from "../motion.ts";
import { type PlacedThing, travelled } from "../solver.ts";
import type { Piece, PrevisApi, Shoot } from "./api.ts";
import { base64, Encoders } from "./encode.ts";
import { makeMannequin } from "./mannequin.ts";
import { makeParticles } from "./particles.ts";
import { seeded } from "./random.ts";
import { makeRoom } from "./room.ts";

/** Kept from before any code that came along could replace them. */
const now = performance.now.bind(performance);
/** Soft things have no shape and no distance, so only the picture in color has them. */
const SOFT = 1;
const SKY = "#cfd9e3";
const STUDIO = "#b9bcc0";
const CLAY = "#b7b3ac";

type Moving = { root: THREE.Object3D; at: (seconds: number) => void };
type Update = (frame: number, seconds: number) => unknown;
type Stage = { shoot: Shoot; canvas: HTMLCanvasElement; renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; moving: Moving[]; update: Update; next: number; encoders?: Encoders };
let stage: Stage | undefined;

async function open(shoot: Shoot): Promise<void> {
  const { shot, room, assets } = shoot.spec;
  const canvas = document.createElement("canvas");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(1);
  renderer.setSize(shot.width, shot.height, false);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // A picture that somebody made has one shader that doesn't compile sooner than a whole shot that is black.
  renderer.debug.onShaderError = (gl, _program, vertex, fragment) => {
    throw new Error(`A shader doesn't compile: ${(gl.getShaderInfoLog(fragment) || gl.getShaderInfoLog(vertex) || "").trim().slice(0, 300)}`);
  };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, shot.width / shot.height, 0.03, 400);
  camera.layers.enable(SOFT);
  light(scene, renderer, room, shoot.isSlow);
  if (room) scene.add(makeRoom(room));
  else scene.add(openFloor());

  const things = new Map<string, THREE.Object3D>();
  const moving: Moving[] = [];
  for (const [index, asset] of assets.entries()) {
    const placed = shoot.plan.things[index];
    if (!placed) throw new Error("A thing has no place.");
    const made = await makeThing(asset, placed, shoot.pictures);
    made.root.name = asset.name || asset.id;
    const [start, turn, scale] = [new THREE.Vector3(...placed.position), placed.rotation.map(THREE.MathUtils.degToRad), new THREE.Vector3(...placed.scale)];
    made.root.rotation.set(turn[0] ?? 0, turn[1] ?? 0, turn[2] ?? 0);
    made.root.scale.copy(scale);
    made.root.position.copy(start);
    scene.add(made.root);
    things.set(asset.id, made.root);
    moving.push({
      root: made.root,
      at(seconds) {
        made.at?.(seconds);
        // Only somebody who walks is somewhere else by then. Anything else stays where code of its own may have put it.
        if (asset.source.type === "mannequin" && asset.source.motion === "walk") made.root.position.copy(start).add(new THREE.Vector3(...travelled({ asset, rotation: placed.rotation, scale: placed.scale }, seconds)));
      },
    });
  }
  stage = { shoot, canvas, renderer, scene, camera, moving, update: () => undefined, next: 0 };
  aim(stage, 0);
  stage.update = await bringCode(stage, things);
}

/** Runs the code that somebody brought along, and returns what it wants to do on every frame. */
async function bringCode({ shoot, scene, camera }: Stage, things: ReadonlyMap<string, THREE.Object3D>): Promise<Update> {
  const { moduleUrl, spec } = shoot;
  if (!moduleUrl) return () => undefined;
  const { width, height, fps, frames } = spec.shot;
  // The same every time, whatever it uses.
  Math.random = seeded(1);
  const code: unknown = await import(/* @vite-ignore */ moduleUrl);
  const build = typeof code === "object" && code !== null && "default" in code ? code.default : undefined;
  if (typeof build !== "function") throw new Error("It has to export one function by default.");
  const controls = Object.fromEntries((spec.controls ?? []).map(({ id, value }) => [id, value]));
  const made: unknown = await build({ THREE, scene, camera, controls, assets: Object.fromEntries(things), shot: { width, height, fps, frames }, random: seeded(2) });
  if (typeof made === "function") return (frame, seconds) => made(frame, seconds);
  if (typeof made === "object" && made !== null && "update" in made && typeof made.update === "function") {
    const { update } = made;
    return (frame, seconds) => update.call(made, frame, seconds);
  }
  return () => undefined;
}

async function makeThing({ source }: PrevisAsset, { scale, needsStool }: PlacedThing, pictures: Shoot["pictures"]): Promise<{ root: THREE.Object3D; at?: (seconds: number) => void }> {
  if (source.type === "mannequin") {
    const { root, pose } = makeMannequin(source.motion ?? "idle", source.color);
    if (needsStool) root.add(stool());
    return { root, at: pose };
  }
  if (source.type === "particles") {
    const { root, at } = makeParticles(source.effect, source.color);
    root.traverse((one) => one instanceof THREE.Mesh && one.layers.set(SOFT));
    return { root, at };
  }
  const root = new THREE.Group();
  const solid = (geometry: THREE.BufferGeometry, material: THREE.Material): void => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    root.add(mesh);
  };
  if (source.type === "picture") {
    const url = pictures[source.assetId];
    if (!url) throw new Error("A picture in this previs isn't here.");
    const texture = await new THREE.TextureLoader().loadAsync(url);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const edge = new THREE.MeshStandardMaterial({ color: "#e9e6df", roughness: 0.8 });
    solid(new THREE.BoxGeometry(1, 1, 0.02), edge);
    const front = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: texture, roughness: 0.75, transparent: true }));
    front.position.z = 0.0105;
    front.receiveShadow = true;
    root.add(front);
    return { root };
  }
  const material = new THREE.MeshStandardMaterial({ color: source.color ?? "#a9a49b", roughness: 0.65 });
  const [x, y, z] = scale.map((side) => Math.max(1e-3, Math.abs(side)));
  // Its edges are a little round whatever its size, so the light finds them.
  const soft = Math.min(0.012, Math.min(x ?? 1, y ?? 1, z ?? 1) * 0.2);
  if (source.shape === "box") solid(new RoundedBoxGeometry(x, y, z, 3, soft).scale(1 / (x ?? 1), 1 / (y ?? 1), 1 / (z ?? 1)), material);
  else if (source.shape === "sphere") solid(new THREE.SphereGeometry(0.5, 48, 32), material);
  else if (source.shape === "capsule") solid(new THREE.CapsuleGeometry(0.25, 0.5, 12, 32), material);
  else solid(new THREE.BoxGeometry(1, 1, 0.02), material);
  return { root };
}

/** Whoever sits on nothing gets one. */
function stool(): THREE.Group {
  const made = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: "#7d6750", roughness: 0.6 });
  const part = (geometry: THREE.BufferGeometry, x: number, y: number, z: number): void => {
    const mesh = new THREE.Mesh(geometry, wood);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    made.add(mesh);
  };
  part(new THREE.CylinderGeometry(0.19, 0.18, 0.045, 36), 0, SEAT - 0.0225, 0);
  for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) part(new THREE.CylinderGeometry(0.016, 0.013, SEAT - 0.04, 12), x * 0.115, (SEAT - 0.04) / 2, z * 0.115);
  return made;
}

/** A studio floor that has no end to see. */
function openFloor(): THREE.Object3D {
  const floor = new THREE.Mesh(new THREE.CircleGeometry(60, 64).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: "#a3a6aa", roughness: 0.95 }));
  floor.receiveShadow = true;
  return floor;
}

function light(scene: THREE.Scene, renderer: THREE.WebGLRenderer, room: PrevisRoom | undefined, isSlow: boolean): void {
  const maker = new THREE.PMREMGenerator(renderer);
  scene.environment = maker.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = room ? 0.26 : 0.42;
  scene.background = new THREE.Color(room ? SKY : STUDIO);
  if (!room) scene.fog = new THREE.Fog(STUDIO, 14, 48);
  const detail = isSlow ? 1024 : 2048;
  const cast = (lamp: THREE.DirectionalLight | THREE.SpotLight): void => {
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(detail, detail);
    lamp.shadow.bias = -0.0004;
    lamp.shadow.normalBias = 0.025;
    lamp.shadow.radius = 4;
    scene.add(lamp, lamp.target);
  };
  const sun = new THREE.DirectionalLight("#fff1dc", room ? 4.2 : 2.4);
  const reach = room ? Math.hypot(room.width, room.depth, room.height) / 2 + 1 : 7;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: reach * 6 });
  if (!room) {
    scene.add(new THREE.HemisphereLight("#eef3f8", "#77736b", 0.9));
    sun.position.set(-3.2, 6, 4.2);
    return cast(sun);
  }
  const { width, depth, height, openings = [] } = room;
  scene.add(new THREE.HemisphereLight("#fdf6ea", "#8a7a66", 0.6));
  // A lamp under the ceiling, a little towards the camera, so faces aren't in the dark.
  const lamp = new THREE.SpotLight("#ffe9cc", 9 + width * depth * 0.32, 0, Math.PI / 2.35, 1, 1.6);
  lamp.position.set(-width * 0.12, height - 0.06, depth * 0.2);
  lamp.target.position.set(0, 0, -depth * 0.05);
  Object.assign(lamp.shadow.camera, { near: 0.1, far: Math.hypot(width, depth, height) + 1 });
  cast(lamp);
  const window = openings.find(({ type }) => type === "window");
  if (!window) return;
  // The sun looks in through the first window, from outside and above.
  const out = { back: [0, -1], front: [0, 1], left: [-1, 0], right: [1, 0] }[window.wall];
  const [x = 0, z = 0] = out;
  const on = new THREE.Vector3(x === 0 ? window.at : (x * width) / 2, (window.sill ?? 0) + window.height / 2, x === 0 ? (z * depth) / 2 : window.at);
  sun.target.position.set(0, height / 2, 0);
  sun.position.copy(sun.target.position).addScaledVector(new THREE.Vector3(x * 1.2 + z * 0.42, 0.95, z * 1.2 - x * 0.42).normalize(), reach * 3);
  // Aimed so that its light falls through the middle of the window.
  const shift = on.clone().sub(sun.target.position).multiplyScalar(0.6);
  sun.position.add(shift);
  sun.target.position.add(shift);
  cast(sun);
}

function aim({ shoot, camera }: Stage, frame: number): void {
  const at = shoot.plan.camera[frame];
  if (!at) return;
  camera.position.set(...at.position);
  // Straight down there is no up, and then the back of the set is.
  camera.up.set(0, 1, 0);
  if (Math.hypot(at.target[0] - at.position[0], at.target[2] - at.position[2]) < 1e-4) camera.up.set(0, 0, -1);
  camera.lookAt(...at.target);
  camera.fov = at.fov;
  camera.updateProjectionMatrix();
}

const clay = new THREE.MeshStandardMaterial({ color: CLAY, roughness: 0.9, metalness: 0 });
const distance = new THREE.ShaderMaterial({
  uniforms: { near: { value: 0 }, far: { value: 1 } },
  vertexShader: /* glsl */ `
    #include <common>
    #include <skinning_pars_vertex>
    #include <morphtarget_pars_vertex>
    varying float ahead;
    void main() {
      #include <skinbase_vertex>
      #include <begin_vertex>
      #include <morphtarget_vertex>
      #include <skinning_vertex>
      #include <project_vertex>
      ahead = -mvPosition.z;
    }`,
  fragmentShader: /* glsl */ `
    uniform float near;
    uniform float far;
    varying float ahead;
    void main() {
      gl_FragColor = vec4(vec3(clamp((far - ahead) / (far - near), 0.0, 1.0)), 1.0);
    }`,
});

/** Draws what is set up now in one of the passes, and leaves everything as it was. */
function render({ renderer, scene, camera, shoot }: Stage, pass: PrevisPass): void {
  if (pass === "color") return renderer.render(scene, camera);
  const { background, fog, overrideMaterial, environmentIntensity } = scene;
  const lamps: { lamp: THREE.Light; color: THREE.Color }[] = [];
  scene.fog = null;
  camera.layers.disable(SOFT);
  if (pass === "depth") {
    const { near, far } = shoot.plan.range;
    Object.assign(distance.uniforms, { near: { value: near }, far: { value: far } });
    scene.background = new THREE.Color("#000000");
    scene.overrideMaterial = distance;
  } else {
    scene.background = new THREE.Color("#8f8f8f");
    scene.overrideMaterial = clay;
    scene.traverse((one) => {
      if (!(one instanceof THREE.Light)) return;
      lamps.push({ lamp: one, color: one.color.clone() });
      const { r, g, b } = one.color;
      one.color.setScalar(r * 0.2126 + g * 0.7152 + b * 0.0722);
    });
  }
  try {
    renderer.render(scene, camera);
  } finally {
    for (const { lamp, color } of lamps) lamp.color.copy(color);
    Object.assign(scene, { background, fog, overrideMaterial, environmentIntensity });
    camera.layers.enable(SOFT);
  }
}

/** Code may say how thick the air is with nothing but a number. Anything else that isn't fog would stop the drawing. */
function clearFog(scene: THREE.Scene): void {
  const fog: unknown = scene.fog;
  if (fog === null || fog instanceof THREE.Fog || fog instanceof THREE.FogExp2) return;
  const color = scene.background instanceof THREE.Color ? scene.background : new THREE.Color(STUDIO);
  scene.fog = typeof fog === "number" && fog > 0 ? new THREE.FogExp2(color.getHex(), fog * 0.25) : null;
}

async function draw(ms: number): Promise<{ next: number; pieces: Piece[] }> {
  if (!stage) throw new Error("Nothing is set up.");
  const { shoot, canvas, moving, scene, encoders } = stage;
  const { frames, fps } = shoot.spec.shot;
  const kept = new Set(shoot.keyframes);
  const pieces: Piece[] = [];
  const until = now() + ms;
  do {
    const frame = stage.next;
    if (frame >= frames) break;
    const seconds = frame / fps;
    aim(stage, frame);
    for (const each of moving) each.at(seconds);
    await stage.update(frame, seconds);
    clearFog(scene);
    for (const pass of shoot.passes) {
      render(stage, pass);
      if (encoders) await encoders.add(pass, canvas, frame);
      const isKept = pass === "color" && kept.has(frame);
      if (encoders && !isKept) continue;
      const data = await png(canvas);
      if (!encoders) pieces.push({ type: "frame", pass, data });
      if (isKept) pieces.push({ type: "keyframe", frame, data });
    }
    stage.next += 1;
  } while (now() < until);
  return { next: stage.next, pieces: [...pieces, ...(encoders?.take() ?? [])] };
}

async function png(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The picture is too large for this computer.");
  return base64(new Uint8Array(await blob.arrayBuffer()));
}

async function encode(): Promise<boolean> {
  if (!stage) throw new Error("Nothing is set up.");
  const encoders = await Encoders.open(stage.shoot.passes, stage.shoot.spec.shot);
  if (encoders) stage.encoders = encoders;
  return encoders !== undefined;
}

const previs: PrevisApi = { open, encode, draw, finish: async () => (await stage?.encoders?.finish()) ?? [] };
// Code that came along runs in this same page. It can't put another one in its place, and the runner still believes nothing it hears from here.
Object.defineProperty(window, "previs", { value: Object.freeze(previs), writable: false, configurable: false });
