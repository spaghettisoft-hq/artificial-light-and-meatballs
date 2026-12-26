// Four walls with a floor and a ceiling. Every face looks in, so a camera behind a wall still sees the room, and the sun
// only gets in where there is a window.
import { BoxGeometry, type BufferGeometry, CanvasTexture, Color, type ColorRepresentation, Group, type Material, Mesh, MeshStandardMaterial, Path, PlaneGeometry, RepeatWrapping, Shape, ShapeGeometry, SRGBColorSpace } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { PrevisOpening, PrevisRoom } from "../../../apps/web/src/protocol/index.ts";
import { seeded } from "./random.ts";

type Wall = { name: PrevisOpening["wall"]; long: number; x: number; z: number; turn: number; /** Which way `at` counts along it. */ sign: 1 | -1 };
type Hole = { type: PrevisOpening["type"]; from: number; to: number; bottom: number; top: number };

const THICK = 0.14;
const DOOR_WAY = 1.6;

export function makeRoom({ width, depth, height, color = "#d8d0c2", floor = "#8a6a4a", ceiling = "#f1eee8", wainscot, openings = [] }: PrevisRoom): Group {
  const room = new Group();
  const paint = (shade: ColorRepresentation, roughness = 0.9): MeshStandardMaterial => new MeshStandardMaterial({ color: shade, roughness });
  const [walls, wood, trim, dark] = [paint(color), paint(wainscot?.color ?? new Color(color).lerp(new Color("#ffffff"), 0.35), 0.6), paint("#f4f1ea", 0.55), paint("#4a4440")];
  const add = (geometry: BufferGeometry, material: Material, parent: Group = room): void => {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
  };
  const boards = paint("#ffffff", 0.55);
  boards.map = planks(floor, width, depth);
  add(new PlaneGeometry(width, depth).rotateX(-Math.PI / 2), boards);
  add(new PlaneGeometry(width, depth).rotateX(Math.PI / 2).translate(0, height, 0), paint(ceiling, 0.95));

  const all: Wall[] = [
    { name: "back", long: width, x: 0, z: -depth / 2, turn: 0, sign: 1 },
    { name: "front", long: width, x: 0, z: depth / 2, turn: Math.PI, sign: -1 },
    { name: "left", long: depth, x: -width / 2, z: 0, turn: Math.PI / 2, sign: -1 },
    { name: "right", long: depth, x: width / 2, z: 0, turn: -Math.PI / 2, sign: 1 },
  ];
  for (const { name, long, x, z, turn, sign } of all) {
    const wall = new Group();
    wall.position.set(x, 0, z);
    wall.rotation.y = turn;
    room.add(wall);
    const holes = openings.filter((one) => one.wall === name).map(({ type, at, width: wide, height: high, sill = 0 }): Hole => ({ type, from: sign * at - wide / 2, to: sign * at + wide / 2, bottom: sill, top: sill + high }));
    add(withHoles(long, height, holes), walls, wall);
    const panels = wainscot ? panelsOf(long, wainscot.height, holes) : skirting(long, holes);
    if (panels) add(panels, wainscot ? wood : trim, wall);
    for (const hole of holes) {
      add(frameOf(hole), trim, wall);
      add(reveal(hole, hole.type === "door" ? DOOR_WAY : THICK), hole.type === "door" ? dark : trim, wall);
    }
  }
  return room;
}

function withHoles(long: number, height: number, holes: readonly Hole[]): BufferGeometry {
  const around = (path: Path, from: number, to: number, bottom: number, top: number): Path => path.moveTo(from, bottom).lineTo(to, bottom).lineTo(to, top).lineTo(from, top).closePath();
  const wall = new Shape();
  around(wall, -long / 2, long / 2, 0, height);
  // A hole that touches the edge has to stay a hairline inside it, or the wall can't be cut into triangles.
  wall.holes = holes.map(({ from, to, bottom, top }) => around(new Path(), Math.max(from, -long / 2 + 1e-3), Math.min(to, long / 2 - 1e-3), Math.max(bottom, 1e-3), Math.min(top, height - 1e-3)));
  return new ShapeGeometry(wall);
}

/** A box on the wall: from here to there along it, that high, and that far into the room. */
const block = (from: number, to: number, bottom: number, top: number, out: number, start = 0): BufferGeometry => new BoxGeometry(to - from, top - bottom, out).translate((from + to) / 2, (bottom + top) / 2, start + out / 2);

/** The parts of a wall that are whole up to this height. */
function between(long: number, upTo: number, holes: readonly Hole[]): [number, number][] {
  const free: [number, number][] = [];
  let at = -long / 2;
  for (const { from, to } of holes.filter(({ bottom }) => bottom < upTo).sort((a, b) => a.from - b.from)) {
    if (from - at > 0.05) free.push([at, from]);
    at = Math.max(at, to);
  }
  if (long / 2 - at > 0.05) free.push([at, long / 2]);
  return free;
}

const skirting = (long: number, holes: readonly Hole[]): BufferGeometry | null => join(between(long, 0.1, holes).map(([from, to]) => block(from, to, 0, 0.1, 0.018)));

function panelsOf(long: number, height: number, holes: readonly Hole[]): BufferGeometry | null {
  const parts = between(long, height, holes).flatMap(([from, to]) => {
    const wide = to - from;
    const made = [block(from, to, 0, height, 0.014), block(from, to, 0, Math.min(0.12, height * 0.2), 0.034), block(from, to, height - 0.035, height, 0.05), block(from, to, height - 0.075, height - 0.035, 0.03)];
    const count = Math.max(1, Math.round(wide / 0.62));
    const [low, high] = [height * 0.27, height * 0.82];
    for (let index = 0; index < count && wide > 0.3; index++) {
      const [left, right] = [from + (index * wide) / count + 0.07, from + ((index + 1) * wide) / count - 0.07];
      const strip = 0.022;
      made.push(block(left, right, low, low + strip, 0.028), block(left, right, high - strip, high, 0.028), block(left, left + strip, low, high, 0.028), block(right - strip, right, low, high, 0.028));
    }
    return made;
  });
  return join(parts);
}

const join = (parts: readonly BufferGeometry[]): BufferGeometry | null => (parts.length > 0 ? mergeGeometries([...parts]) : null);

function frameOf({ type, from, to, bottom, top }: Hole): BufferGeometry {
  const edge = 0.07;
  const parts = [block(from - edge, from, bottom, top + edge, 0.03), block(to, to + edge, bottom, top + edge, 0.03), block(from, to, top, top + edge, 0.03)];
  if (type === "window") {
    const [x, y] = [(from + to) / 2, (bottom + top) / 2];
    parts.push(block(from - edge - 0.02, to + edge + 0.02, bottom - 0.04, bottom, 0.09), block(x - 0.018, x + 0.018, bottom, top, 0.03, -0.06), block(from, to, y - 0.018, y + 0.018, 0.03, -0.06));
    for (const [left, right] of [[from, from + 0.03], [to - 0.03, to]] as const) parts.push(block(left, right, bottom, top, 0.03, -0.06));
  }
  const made = join(parts);
  if (!made) throw new Error("A frame has parts.");
  return made;
}

/** What shows through an opening of the wall itself. A door leads into a dark hallway. */
function reveal({ type, from, to, bottom, top }: Hole, deep: number): BufferGeometry {
  const [wide, high, x, y] = [to - from, top - bottom, (from + to) / 2, (bottom + top) / 2];
  const sides = [
    new PlaneGeometry(deep, high).rotateY(Math.PI / 2).translate(from, y, -deep / 2),
    new PlaneGeometry(deep, high).rotateY(-Math.PI / 2).translate(to, y, -deep / 2),
    new PlaneGeometry(wide, deep).rotateX(-Math.PI / 2).translate(x, bottom, -deep / 2),
    new PlaneGeometry(wide, deep).rotateX(Math.PI / 2).translate(x, top, -deep / 2),
    ...(type === "door" ? [new PlaneGeometry(wide, high).translate(x, y, -deep)] : []),
  ];
  const made = join(sides);
  if (!made) throw new Error("An opening has sides.");
  return made;
}

/** Floorboards of one color, each a little lighter or darker than the next. */
function planks(color: string, width: number, depth: number): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1024;
  const pen = canvas.getContext("2d");
  const next = seeded(7);
  const [rows, base] = [8, new Color(color)];
  const tall = canvas.height / rows;
  for (let row = 0; pen && row < rows; row++) {
    for (let x = -next() * 500; x < canvas.width; ) {
      const long = 380 + next() * 300;
      const shade = base.clone().offsetHSL((next() - 0.5) * 0.012, 0, (next() - 0.5) * 0.055);
      pen.fillStyle = `#${shade.getHexString()}`;
      pen.fillRect(x, row * tall, long, tall);
      pen.strokeStyle = `#${shade.clone().multiplyScalar(0.55).getHexString()}`;
      pen.lineWidth = 1.5;
      pen.strokeRect(x, row * tall, long, tall);
      pen.globalAlpha = 0.07;
      for (let line = 0; line < 7; line++) {
        const y = (row + next()) * tall;
        pen.beginPath();
        pen.moveTo(x, y);
        pen.bezierCurveTo(x + long / 3, y + next() * 8 - 4, x + (long * 2) / 3, y + next() * 8 - 4, x + long, y);
        pen.stroke();
      }
      pen.globalAlpha = 1;
      x += long;
    }
  }
  const made = new CanvasTexture(canvas);
  made.colorSpace = SRGBColorSpace;
  made.wrapS = made.wrapT = RepeatWrapping;
  made.repeat.set(width / 2.2, depth / 1.3);
  made.anisotropy = 8;
  return made;
}
