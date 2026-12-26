// Works out a previs before anything is drawn: where each thing stands, where the camera is on every frame, and what
// about that won't look right. The same spec always gives the same numbers. In meters and degrees, with +z to the front.
import type { PrevisAsset, PrevisDiagnostic, PrevisFraming, PrevisRoom, PrevisSpec, ShotSpec } from "../../apps/web/src/protocol/index.ts";
import { BODY, headAt, SEAT, travelAt } from "./motion.ts";

export type Point = [number, number, number];
export type CameraFrame = { position: Point; target: Point; /** From the bottom of the picture to its top. */ fov: number };
/** A thing with nothing left to work out. Somebody who walks starts here. */
export type PlacedThing = { id: string; position: Point; rotation: Point; scale: Point; /** They sit on nothing, so they get a stool. */ needsStool: boolean };
export type Plan = {
  things: PlacedThing[];
  /** One for each frame. */
  camera: CameraFrame[];
  /** What is white and what is black where only the distance shows. It stays the same through the shot, so nothing flickers. */
  range: { near: number; far: number };
  diagnostics: PrevisDiagnostic[];
};

type Box = { min: Point; max: Point };
type Thing = { asset: PrevisAsset; position: Point; rotation: Point; scale: Point; box: Box };

const DEFAULT_GAP = 0.15;
const DEFAULT_LENS = 35;
/** The longer side of a full-frame picture, in millimeters. */
const SENSOR = 36;
/** How near a wall the camera may come before it shows on the picture. */
const CLIP = 0.05;
/** A picture on a wall and a chair against it are still inside. */
const THROUGH = 0.15;
const MOST_DIAGNOSTICS = 20;

const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a: Point, by: number): Point => [a[0] * by, a[1] * by, a[2] * by];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = (a: Point): number => Math.hypot(...a);
const unit = (a: Point, otherwise: Point): Point => (size(a) > 1e-9 ? times(a, 1 / size(a)) : otherwise);
const middle = ({ min, max }: Box): Point => times(add(min, max), 0.5);
const rad = (degrees: number): number => (degrees * Math.PI) / 180;
const deg = (angle: number): number => (angle * 180) / Math.PI;
const mix = (from: number, to: number, part: number): number => from + (to - from) * part;
const AXES = [0, 1, 2] as const;

/** Around x, then y, then z of the thing itself, as three.js has it. */
function turned(point: Point, [x, y, z]: Point): Point {
  const [a, b, c] = [rad(x), rad(y), rad(z)];
  const aroundZ: Point = [point[0] * Math.cos(c) - point[1] * Math.sin(c), point[0] * Math.sin(c) + point[1] * Math.cos(c), point[2]];
  const aroundY: Point = [aroundZ[0] * Math.cos(b) + aroundZ[2] * Math.sin(b), aroundZ[1], aroundZ[2] * Math.cos(b) - aroundZ[0] * Math.sin(b)];
  return [aroundY[0], aroundY[1] * Math.cos(a) - aroundY[2] * Math.sin(a), aroundY[1] * Math.sin(a) + aroundY[2] * Math.cos(a)];
}

/** How far a thing reaches from its own place, before it is turned. */
function reach({ source }: PrevisAsset, scale: Point): Box {
  const across = (x: number, bottom: number, top: number, z: number): Box => {
    const ends = [[-x, bottom, -z], [x, top, z]].map((end) => AXES.map((axis) => (end[axis] ?? 0) * scale[axis]));
    const pick = (choose: typeof Math.min): Point => [choose(ends[0]?.[0] ?? 0, ends[1]?.[0] ?? 0), choose(ends[0]?.[1] ?? 0, ends[1]?.[1] ?? 0), choose(ends[0]?.[2] ?? 0, ends[1]?.[2] ?? 0)];
    return { min: pick(Math.min), max: pick(Math.max) };
  };
  if (source.type === "mannequin") return source.motion === "sit" ? across(0.27, 0, 1.33, 0.4) : across(0.27, 0, BODY.height, 0.18);
  if (source.type === "particles") return across(0.1, 0, 0.2, 0.1);
  if (source.type === "picture" || source.shape === "plane") return across(0.5, -0.5, 0.5, 0.01);
  return source.shape === "capsule" ? across(0.25, -0.5, 0.5, 0.25) : across(0.5, -0.5, 0.5, 0.5);
}

function boxOf(asset: PrevisAsset, rotation: Point, scale: Point): Box {
  const { min, max } = reach(asset, scale);
  const corners = [min[0], max[0]].flatMap((x) => [min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z) => turned([x, y, z], rotation))));
  const pick = (choose: (...values: number[]) => number): Point => [choose(...corners.map(([x]) => x)), choose(...corners.map(([, y]) => y)), choose(...corners.map(([, , z]) => z))];
  return { min: pick(Math.min), max: pick(Math.max) };
}

const moved = ({ min, max }: Box, by: Point): Box => ({ min: add(min, by), max: add(max, by) });

/** How far each thing is turned to what it faces, by its id. */
type Turns = ReadonlyMap<string, number>;

/**
 * Puts each thing where its `position` or its `place` says. The ones it goes by come before it. It goes by how a thing
 * stands once it is turned, so a long table that faces somebody doesn't end up in them.
 */
function placeAll(assets: readonly PrevisAsset[], turns: Turns): Thing[] {
  const things = new Map<string, Thing>();
  for (const asset of assets) {
    const { place, position: asked = [0, 0, 0], rotation: [tilt, turn, roll] = [0, 0, 0], scale = [1, 1, 1] } = asset;
    // Its `rotation` goes on top of what it faces.
    const rotation: Point = [tilt, turn + (turns.get(asset.id) ?? 0), roll];
    const own = boxOf(asset, rotation, scale);
    const near = (id: string | undefined): Box | undefined => (id === undefined ? undefined : things.get(id)?.box);
    const [on, left, right, front, back] = [near(place?.on), near(place?.leftOf), near(place?.rightOf), near(place?.inFrontOf), near(place?.behind)];
    const [side, along] = [left ?? right, front ?? back];
    const [forX, forZ] = [side ?? along ?? on, along ?? side ?? on];
    let at: Point = [0, 0, 0];
    if (forX && forZ) {
      const gap = place?.gap ?? DEFAULT_GAP;
      const center = middle(own);
      const x = left ? left.min[0] - gap - own.max[0] : right ? right.max[0] + gap - own.min[0] : middle(forX)[0] - center[0];
      const z = front ? front.max[2] + gap - own.min[2] : back ? back.min[2] - gap - own.max[2] : middle(forZ)[2] - center[2];
      // Whoever sits on something has their hips on it, and their feet where they reach.
      const isSitting = asset.source.type === "mannequin" && asset.source.motion === "sit";
      const y = on ? (isSitting ? Math.max(0, on.max[1] - SEAT * scale[1]) : on.max[1] - own.min[1]) : -own.min[1];
      at = [x, y, z];
    }
    const position = add(at, asked);
    things.set(asset.id, { asset, position, rotation, scale, box: moved(own, position) });
  }
  return [...things.values()];
}

/** How each thing has to be turned from where it stands now. `eye` is where the camera begins. */
function turnsOf(things: readonly Thing[], eye: Point): Map<string, number> {
  const byId = new Map(things.map((thing) => [thing.asset.id, thing]));
  return new Map(
    things.flatMap(({ asset, position }) => {
      const { facing } = asset.place ?? {};
      if (facing === undefined) return [];
      const other = byId.get(facing);
      const [x, , z] = minus(other ? middle(other.box) : eye, position);
      return [[asset.id, Math.hypot(x, z) < 1e-6 ? 0 : deg(Math.atan2(x, z))] as const];
    }),
  );
}

/** The short way around from one turn to another. */
const shortWay = (from: number, to: number): number => ((((to - from + 180) % 360) + 360) % 360) - 180;
const ROUNDS = 32;
/** In degrees. Nobody sees less. */
const CLOSE = 0.01;

type Staged = { things: Thing[]; subject: Thing | undefined; path: CameraFrame[] };

/**
 * Where a thing goes depends on how it is turned, and how it is turned on where everything is. So each round puts all of it
 * where the turns of the one before say, until they hold. Later rounds go half the way, so that two can't swing past each other for ever.
 */
function stageAll({ shot, assets }: PrevisSpec): Staged {
  let turns: Turns = new Map();
  for (let round = 1; ; round++) {
    const things = placeAll(assets, turns);
    const subject =
      things.find(({ asset }) => asset.id === shot.framing?.subject) ?? things.find(({ asset }) => asset.source.type === "mannequin") ?? things.find(({ asset }) => asset.source.type !== "particles");
    const path = pathOf(shot, subject);
    const wanted = turnsOf(things, path[0]?.position ?? [0, 0, 1]);
    const now = turns;
    if (round === ROUNDS || [...wanted].every(([id, turn]) => Math.abs(shortWay(now.get(id) ?? 0, turn)) < CLOSE)) return { things, subject, path };
    turns = round < 6 ? wanted : new Map([...wanted].map(([id, turn]) => [id, (now.get(id) ?? 0) + shortWay(now.get(id) ?? 0, turn) / 2]));
  }
}

const motionOf = ({ source }: PrevisAsset) => (source.type === "mannequin" ? (source.motion ?? "idle") : undefined);

/** How far a thing is from where it started. */
export function travelled({ asset, rotation, scale }: Pick<Thing, "asset" | "rotation" | "scale">, seconds: number): Point {
  const motion = motionOf(asset);
  if (motion !== "walk") return [0, 0, 0];
  return turned([0, 0, travelAt(motion, seconds) * scale[2]], [0, rotation[1], 0]);
}

/** What the camera goes for: a head, or the middle of anything else. */
function focusOf(thing: Thing, seconds: number): Point {
  const motion = motionOf(thing.asset);
  const gone = travelled(thing, seconds);
  if (!motion) return add(middle(thing.box), gone);
  const { up, ahead } = headAt(motion, seconds);
  return add(add(thing.position, gone), turned([0, up * thing.scale[1], ahead * thing.scale[2]], thing.rotation));
}

/** Where to look for a thing in the picture. Of somebody it is enough to see their head or their middle. */
function seenAt(thing: Thing, seconds: number): Point[] {
  const focus = focusOf(thing, seconds);
  if (!motionOf(thing.asset)) return [focus];
  return [focus, [focus[0], (focus[1] + thing.position[1]) / 2, focus[2]]];
}

type Size = NonNullable<PrevisFraming["size"]>;
/** How much of a person each size shows, and how far under the top of their head its middle is. In meters of somebody 1.78 tall. */
const PERSON: Record<Exclude<Size, "WS">, { shown: number; below: number }> = { MS: { shown: 0.92, below: 0.36 }, MCU: { shown: 0.58, below: 0.21 }, CU: { shown: 0.36, below: 0.14 } };
/** How many times a thing fits into the picture. */
const THING: Record<Size, number> = { WS: 1.8, MS: 1.25, MCU: 0.9, CU: 0.55 };

/** What the picture is of at this size: its middle, how much of it shows from the bottom to the top, and how far it reaches to the camera. */
function shownAt(subject: Thing | undefined, wanted: Size, aspect: number): { center: Point; tall: number; nearer: number } {
  if (!subject) return { center: [0, 0.9, 0], tall: THING[wanted], nearer: 0 };
  const motion = motionOf(subject.asset);
  if (!motion) {
    const { min, max } = subject.box;
    const [wide, high, deep] = minus(max, min);
    return { center: middle(subject.box), tall: Math.max(0.05, high, wide / aspect) * THING[wanted], nearer: deep / 2 };
  }
  const tallness = Math.abs(subject.scale[1]) || 1;
  const top = subject.position[1] + (headAt(motion, 0).up + BODY.head / 2) * tallness;
  const [x, bottom, z] = subject.position;
  if (wanted === "WS") return { center: [x, (top + bottom) / 2, z], tall: (top - bottom) * 1.3, nearer: 0.15 };
  const { shown, below } = PERSON[wanted];
  return { center: [x, top - below * tallness, z], tall: shown * tallness, nearer: 0.1 };
}

/** What a lens sees from the bottom to the top. The longer side of the picture is the longer side of the film. */
export function fovOf(lens: number, { width, height }: Pick<ShotSpec, "width" | "height">): number {
  const tall = (SENSOR / 2) * Math.min(1, height / width);
  return deg(2 * Math.atan(tall / lens));
}

const wideOf = (fov: number, aspect: number): number => 2 * Math.atan(Math.tan(rad(fov) / 2) * aspect);

/** The path the camera has before any `move`. */
function pathOf(shot: ShotSpec, subject: Thing | undefined): CameraFrame[] {
  const { camera, framing, frames, width, height } = shot;
  const aspect = width / height;
  const lens = framing?.lens;
  const keys = camera ?? [];
  const [first] = keys;
  let at = 0;
  const path = Array.from({ length: frames }, (_, frame): CameraFrame => {
    while ((keys[at + 1]?.at ?? Number.POSITIVE_INFINITY) <= frame) at += 1;
    const [from, to] = [keys[at], keys[at + 1]];
    if (!from) return { position: [0, 0, 1], target: [0, 0, 0], fov: fovOf(lens ?? DEFAULT_LENS, shot) };
    const part = to ? (frame - from.at) / (to.at - from.at) : 0;
    const between = (a: Point, b: Point): Point => add(times(a, 1 - part), times(b, part));
    const fov = lens === undefined ? mix(from.fov, (to ?? from).fov, part) : fovOf(lens, shot);
    return { position: between(from.position, (to ?? from).position), target: between(from.target, (to ?? from).target), fov };
  });
  const wanted = framing?.size ?? (first ? undefined : "MS");
  const [start] = path;
  if (!wanted || !start) return path;
  const { center, tall, nearer } = shownAt(subject, wanted, aspect);
  const away = tall / 2 / Math.tan(rad(start.fov) / 2) + nearer;
  // A little from above, as somebody next to the camera sees it. With a camera of its own, from where that is.
  const above = rad(wanted === "WS" ? 6 : 3);
  const usual: Point = [0, Math.sin(above), Math.cos(above)];
  const view = minus(start.position, start.target);
  const [towards, by] = first && size(view) > 1e-6 ? [unit(view, usual), away / size(view)] : [usual, 1];
  const isFixed = !first || size(view) <= 1e-6;
  return path.map(({ position, target, fov }) => {
    const lookAt = add(center, times(minus(target, start.target), by));
    return { target: lookAt, position: add(lookAt, isFixed ? times(towards, away) : times(minus(position, target), by)), fov };
  });
}

/** Starts and ends softly. */
const ease = (part: number): number => part * part * (3 - 2 * part);
const aroundUp = ([x, y, z]: Point, angle: number): Point => [x * Math.cos(angle) + z * Math.sin(angle), y, z * Math.cos(angle) - x * Math.sin(angle)];

type About = { /** How far whoever it is about has walked by then. */ gone: (frame: number) => Point; /** What it goes closer to. Without it, whatever the camera looks at. */ focus?: Point | undefined };

/** Puts a move on top of the path. */
function withMove(path: readonly CameraFrame[], move: PrevisFraming["move"], aspect: number, { gone, focus }: About): CameraFrame[] {
  const last = Math.max(1, path.length - 1);
  const walks = size(gone(last)) > 0.05;
  return path.map((now, frame) => {
    const { position, target, fov } = now;
    const part = ease(frame / last);
    const view = minus(position, target);
    const away = size(view);
    const forward = unit(times(view, -1), [0, 0, -1]);
    const right = unit(cross(forward, [0, 1, 0]), [1, 0, 0]);
    const wide = wideOf(fov, aspect);
    const along = walks ? gone(frame) : ([0, 0, 0] as Point);
    // Around one point, so a face stays where it is in the picture while it grows.
    const closer = (by: number): CameraFrame => {
      const center = focus ?? target;
      return { fov, position: add(center, times(minus(position, center), by)), target: add(center, times(minus(target, center), by)) };
    };
    switch (move) {
      case "pushIn":
        return closer(1 - 0.4 * part);
      case "pullOut":
        return closer(1 + 0.6 * part);
      case "dollyTrack": {
        // Next to somebody who walks, and past anybody else.
        const by = walks ? along : times(right, away * Math.tan(wide / 2) * (part - 0.5));
        return { ...now, position: add(position, by), target: add(target, by) };
      }
      case "orbit":
        return { ...now, target: add(target, along), position: add(add(target, along), aroundUp(view, rad(50) * part)) };
      case "pan":
        if (walks) return { ...now, target: add(target, along) };
        return { ...now, target: add(position, aroundUp(times(view, -1), -0.6 * wide * (part - 0.5))) };
      case "tilt": {
        const angle = 0.6 * rad(fov) * (part - 0.5);
        const up = cross(right, forward);
        return { ...now, target: add(position, add(times(forward, away * Math.cos(angle)), times(up, away * Math.sin(angle)))) };
      }
      case "crane":
        return { ...now, position: add(position, [0, 0.35 * away * part, 0]) };
      case "static":
      case undefined:
        return now;
      default: {
        const _exhaustive: never = move;
        return _exhaustive;
      }
    }
  });
}

/** Where a point is in the picture: 1 and -1 are its edges. Nothing when it is behind the camera. */
function onPicture(point: Point, { position, target, fov }: CameraFrame, aspect: number): [number, number] | undefined {
  const forward = unit(minus(target, position), [0, 0, -1]);
  const right = unit(cross(forward, [0, 1, 0]), [1, 0, 0]);
  const up = cross(right, forward);
  const from = minus(point, position);
  const ahead = dot(from, forward);
  if (ahead <= 0.01) return undefined;
  const tall = Math.tan(rad(fov) / 2) * ahead;
  return [dot(from, right) / (tall * aspect), dot(from, up) / tall];
}

/** The stretches of frames on which something is so. A pause shorter than `short` doesn't end one. */
function stretches(frames: number, short: number, isSo: (frame: number) => boolean): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  for (let frame = 0; frame < frames; frame++) {
    if (!isSo(frame)) continue;
    const last = found.at(-1);
    if (last && frame - last.to <= Math.max(1, short)) last.to = frame;
    else found.push({ from: frame, to: frame });
  }
  return found;
}

const isPast = ({ min, max }: Box, { width, depth, height }: PrevisRoom, by: number): boolean =>
  min[0] < -width / 2 - by || max[0] > width / 2 + by || min[2] < -depth / 2 - by || max[2] > depth / 2 + by || max[1] > height + by || min[1] < -by;

function lookOver({ shot, room }: PrevisSpec, things: readonly Thing[], subject: Thing | undefined, camera: readonly CameraFrame[]): PrevisDiagnostic[] {
  const { frames, fps, width, height } = shot;
  const place = (frame: number): Point => camera[frame]?.position ?? [0, 0, 0];
  const nameOf = ({ asset }: Thing): string => asset.name.trim() || asset.id;
  const say = (kind: PrevisDiagnostic["kind"], what: string, fix: string, isSo: (frame: number) => boolean, thing?: Thing): PrevisDiagnostic[] =>
    stretches(frames, fps / 2, isSo).map(({ from, to }) => ({ kind, ...(thing && { thing: thing.asset.id }), from, to, what: `${what} on ${from === to ? `frame ${from}` : `frames ${from}–${to}`}`, fix }));
  const isInWall = (frame: number): boolean => {
    const at = place(frame);
    return room ? isPast({ min: at, max: at }, room, -CLIP) : at[1] < CLIP;
  };
  const isLost = (thing: Thing) => (frame: number): boolean => {
    const now = camera[frame];
    return !now || seenAt(thing, frame / fps).every((point) => (onPicture(point, now, width / height) ?? [2, 2]).some((side) => Math.abs(side) > 1));
  };
  const bodies = things.filter(({ asset: { source } }) => source.type === "mannequin" || (source.type === "shape" && source.shape !== "plane"));
  const isIn = (thing: Thing) => (frame: number): boolean => {
    const { min, max } = moved(thing.box, travelled(thing, frame / fps));
    const at = place(frame);
    if (motionOf(thing.asset)) {
      // The arms and the knees reach further than a body does.
      const [x, , z] = minus(at, add(thing.position, travelled(thing, frame / fps)));
      return Math.hypot(x, z) < 0.18 * Math.abs(thing.scale[0]) && at[1] > min[1] && at[1] < max[1];
    }
    return AXES.every((axis) => at[axis] > min[axis] && at[axis] < max[axis]);
  };
  const isOut = (thing: Thing) => (frame: number): boolean => room !== undefined && isPast(moved(thing.box, travelled(thing, frame / fps)), room, THROUGH);
  const solid = things.filter(({ asset }) => asset.source.type !== "particles");
  return [
    ...(subject ? say("outOfFrame", `${nameOf(subject)} out of frame`, "Pick a wider size or a shorter lens, or a move that stays with them.", isLost(subject), subject) : []),
    ...say("cameraInWall", room ? "camera clips wall" : "camera goes under the floor", room ? "Pick a closer size or a shorter lens, or make the room larger." : "Move the camera up.", isInWall),
    ...bodies.flatMap((thing) => say("cameraInThing", `camera goes through ${nameOf(thing)}`, "Move it out of the way, or pick another move.", isIn(thing), thing)),
    ...solid.flatMap((thing) => say("outsideRoom", `${nameOf(thing)} outside the room`, "Move it further in, or make the room larger.", isOut(thing), thing)),
  ].slice(0, MOST_DIAGNOSTICS);
}

function rangeOf({ room }: PrevisSpec, things: readonly Thing[], camera: readonly CameraFrame[]): { near: number; far: number } {
  const boxes = things.map(({ box }) => box);
  const whole: Box | undefined = room && { min: [-room.width / 2, 0, -room.depth / 2], max: [room.width / 2, room.height, room.depth / 2] };
  let [near, far] = [Number.POSITIVE_INFINITY, 0];
  // The path is smooth, so a few places on it are enough.
  const every = Math.max(1, Math.floor(camera.length / 48));
  for (let frame = 0; frame < camera.length; frame += every) {
    const at = camera[frame]?.position ?? [0, 0, 0];
    for (const box of boxes) near = Math.min(near, size(minus(at, AXES.map((axis) => Math.min(box.max[axis], Math.max(box.min[axis], at[axis]))) as Point)));
    for (const { min, max } of whole ? [whole] : boxes) far = Math.max(far, size(AXES.map((axis) => Math.max(Math.abs(min[axis] - at[axis]), Math.abs(max[axis] - at[axis]))) as Point));
  }
  const start = Math.max(0.1, (Number.isFinite(near) ? near : 1) * 0.8);
  return { near: start, far: Math.max(start + 1, whole ? far : far * 1.4 + 2) };
}

export function solve(spec: PrevisSpec): Plan {
  const { shot } = spec;
  const aspect = shot.width / shot.height;
  const { things, subject, path } = stageAll(spec);
  // A camera with keys of its own looks where it was told to.
  const isFramed = shot.camera === undefined || shot.framing?.size !== undefined;
  const camera = withMove(path, shot.framing?.move, aspect, {
    gone: (frame) => (subject ? travelled(subject, frame / shot.fps) : [0, 0, 0]),
    focus: isFramed && subject ? focusOf(subject, 0) : undefined,
  });
  return {
    things: things.map(({ asset, position, rotation, scale }) => ({ id: asset.id, position, rotation, scale, needsStool: motionOf(asset) === "sit" && asset.place?.on === undefined })),
    camera,
    range: rangeOf(spec, things, camera),
    diagnostics: lookOver(spec, things, subject, camera),
  };
}
