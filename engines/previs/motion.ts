// How a mannequin moves. The solver asks here where a head is, and the page how every joint is turned, so both know the
// same person. Nothing reads a clock: the seconds decide everything. Angles are in degrees, and lengths in meters.
import type { PrevisMotion } from "../../apps/web/src/protocol/index.ts";

/** One of 1.78 meters, before their `scale`. */
export const BODY = { height: 1.78, head: 0.23, neck: 0.08, torso: 0.53, thigh: 0.44, shin: 0.43, ankle: 0.08, heel: 0.07, toe: 0.18, hip: 0.095, shoulder: 0.19, upperArm: 0.29, forearm: 0.26 } as const;
/** How high somebody sits, and how far over it their hips are. */
export const SEAT = 0.45;
const THIGH_RADIUS = 0.09;

const CHANNELS = [
  /** `lean` is forward, `turn` to their left and `tilt` to their left side. */
  "lean", "turn", "tilt", "nod", "look",
  /** Forward from hanging down. A knee and an elbow bend the way they can. `foot` is how far the toes are up, over the floor. */
  "thighL", "kneeL", "footL", "thighR", "kneeR", "footR",
  /** `out` is away from the body, and `side` turns the forearm further that way. */
  "armL", "outL", "elbowL", "sideL", "armR", "outR", "elbowR", "sideR",
] as const;
type Channel = (typeof CHANNELS)[number];
export type Joints = Record<Channel, number>;
type Key = { at: number } & Partial<Joints>;
/** A clip that goes around. A joint that a key doesn't name stays between its neighbors, and one that no key names is at rest. */
type Clip = { seconds: number; keys: readonly Key[] };

const REST: Joints = { lean: 0, turn: 0, tilt: 0, nod: 0, look: 0, thighL: 2, kneeL: 4, footL: 0, thighR: -2, kneeR: 4, footR: 0, armL: 3, outL: 7, elbowL: 14, sideL: 0, armR: 3, outR: 7, elbowR: 14, sideR: 0 };

/** One leg through a whole step, from the moment its heel comes down. The other one is half a step behind. */
const STEP = [
  { at: 0, thigh: 25, knee: 4, foot: 18 }, { at: 0.1, thigh: 21, knee: 14, foot: 0 }, { at: 0.25, thigh: 5, knee: 7, foot: 0 }, { at: 0.4, thigh: -12, knee: 6, foot: -6 },
  { at: 0.5, thigh: -19, knee: 22, foot: -32 }, { at: 0.62, thigh: -5, knee: 58, foot: -38 }, { at: 0.75, thigh: 17, knee: 52, foot: -8 }, { at: 0.9, thigh: 28, knee: 14, foot: 14 },
] as const;
const half = (at: number): number => (at + 0.5) % 1;
const WALK: Clip = {
  seconds: 1.08,
  keys: [
    ...STEP.map(({ at, thigh, knee, foot }) => ({ at, thighL: thigh, kneeL: knee, footL: foot })),
    ...STEP.map(({ at, thigh, knee, foot }) => ({ at: half(at), thighR: thigh, kneeR: knee, footR: foot })),
    { at: 0, armL: -20, elbowL: 12, armR: 24, elbowR: 32, turn: -6, look: 5, lean: 4 },
    { at: 0.25, armL: 2, elbowL: 20, armR: 2, elbowR: 20, turn: 0, look: 0, lean: 3, tilt: 1.5 },
    { at: 0.5, armL: 24, elbowL: 32, armR: -20, elbowR: 12, turn: 6, look: -5, lean: 4 },
    { at: 0.75, armL: 2, elbowL: 20, armR: 2, elbowR: 20, turn: 0, look: 0, lean: 3, tilt: -1.5 },
  ],
};

const CLIPS: Record<PrevisMotion, Clip> = {
  idle: {
    seconds: 4.8,
    keys: [
      { at: 0, lean: 0, tilt: -0.8, look: 0, nod: 0, armL: 2, armR: 4, elbowL: 13, elbowR: 15 },
      { at: 0.25, lean: 1.4, tilt: 0, look: 5, nod: 2, armL: 4, armR: 5, elbowL: 16, elbowR: 17 },
      { at: 0.5, lean: 0.2, tilt: 0.8, look: 3, nod: 0, armL: 4, armR: 2, elbowL: 15, elbowR: 13 },
      { at: 0.75, lean: 1.4, tilt: 0, look: -5, nod: 1, armL: 3, armR: 3, elbowL: 14, elbowR: 16 },
    ],
  },
  walk: WALK,
  sit: {
    seconds: 6,
    keys: [
      { at: 0, thighL: 86, kneeL: 86, thighR: 86, kneeR: 90, lean: -3, armL: 24, elbowL: 27, outL: 9, armR: 24, elbowR: 27, outR: 9, look: -8, nod: 2 },
      { at: 0.35, lean: 1, armL: 25, armR: 27, elbowR: 32, look: 12, nod: 5 },
      { at: 0.65, lean: 3, armL: 27, armR: 26, elbowR: 26, look: 4, nod: 9 },
    ],
  },
  reach: {
    seconds: 3.2,
    keys: [
      { at: 0, lean: 1, turn: 0, armR: 8, outR: 6, elbowR: 24, armL: 3, look: 0, nod: 4, kneeL: 5, thighL: 6 },
      { at: 0.14, lean: 0, turn: -3, armR: 24, outR: 9, elbowR: 74, nod: 8 },
      { at: 0.4, lean: 13, turn: 16, armR: 74, outR: 3, elbowR: 10, armL: -8, nod: 10, kneeL: 14, thighL: 15 },
      { at: 0.6, lean: 14, turn: 17, armR: 76, outR: 3, elbowR: 8, armL: -9, nod: 10, kneeL: 15, thighL: 16 },
      { at: 0.82, lean: 4, turn: 3, armR: 34, outR: 7, elbowR: 62, armL: 1, nod: 6, kneeL: 7, thighL: 8 },
    ],
  },
  wave: {
    seconds: 1.1,
    keys: [
      { at: 0, armR: 8, outR: 82, sideR: 66, elbowR: 6, tilt: -2, look: 0, nod: -2 },
      { at: 0.5, armR: 8, outR: 86, sideR: 112, elbowR: 6, tilt: -4, look: 3, nod: 1 },
    ],
  },
  jump: {
    seconds: 1.7,
    keys: [
      { at: 0, lean: 0, armL: 4, armR: 4, outL: 8, outR: 8 },
      { at: 0.22, lean: 30, nod: -14, thighL: 62, kneeL: 98, thighR: 62, kneeR: 98, armL: -42, armR: -42, elbowL: 10, elbowR: 10 },
      { at: 0.36, lean: 2, nod: -10, thighL: -4, kneeL: 2, footL: -48, thighR: -4, kneeR: 2, footR: -48, armL: 146, armR: 146, elbowL: 14, elbowR: 14 },
      { at: 0.5, lean: 6, nod: 0, thighL: 34, kneeL: 48, footL: -20, thighR: 26, kneeR: 44, footR: -20, armL: 128, armR: 128, elbowL: 24, elbowR: 24 },
      { at: 0.64, lean: 8, nod: 4, thighL: 16, kneeL: 14, footL: -8, thighR: 16, kneeR: 14, footR: -8, armL: 70, armR: 70 },
      { at: 0.74, lean: 24, nod: -6, thighL: 48, kneeL: 76, footL: 0, thighR: 48, kneeR: 76, footR: 0, armL: 26, armR: 26, outL: 20, outR: 20 },
      { at: 0.92, lean: 2, thighL: 4, kneeL: 8, footL: 0, thighR: 0, kneeR: 8, footR: 0, armL: 4, armR: 4, outL: 8, outR: 8 },
    ],
  },
};
/** The part of a jump that is in the air, and how high it goes for its length. */
const AIR = { from: 0.36, to: 0.64 };
const GRAVITY = 9.81;

type Track = readonly { at: number; value: number }[];
const tracks = new Map<PrevisMotion, Partial<Record<Channel, Track>>>();

function tracksOf(motion: PrevisMotion): Partial<Record<Channel, Track>> {
  const known = tracks.get(motion);
  if (known) return known;
  const made: Partial<Record<Channel, Track>> = {};
  for (const channel of CHANNELS) {
    const track = CLIPS[motion].keys.flatMap(({ at, [channel]: value }) => (value === undefined ? [] : [{ at, value }]));
    if (track.length > 0) made[channel] = track.sort((one, other) => one.at - other.at);
  }
  tracks.set(motion, made);
  return made;
}

/** Goes smoothly through every key and around the end, and never past a key where the joint turns back. */
function valueAt(track: Track, phase: number): number {
  const count = track.length;
  const next = track.findIndex(({ at }) => at > phase);
  const key = (index: number): { at: number; value: number } => {
    const around = Math.floor(index / count);
    const one = track[index - around * count] ?? { at: 0, value: 0 };
    return { at: one.at + around, value: one.value };
  };
  const from = (next < 0 ? count : next) - 1;
  const [before, a, b, after] = [key(from - 1), key(from), key(from + 1), key(from + 2)];
  const slope = (p: { at: number; value: number }, q: { at: number; value: number }): number => (q.value - p.value) / Math.max(1e-6, q.at - p.at);
  const through = (left: number, right: number): number => (left * right <= 0 ? 0 : (2 * left * right) / (left + right));
  const span = Math.max(1e-6, b.at - a.at);
  const u = (phase - a.at) / span;
  const [start, end] = [through(slope(before, a), slope(a, b)) * span, through(slope(a, b), slope(b, after)) * span];
  return a.value + u * (start + u * (3 * (b.value - a.value) - 2 * start - end + u * (2 * (a.value - b.value) + start + end)));
}

export type Pose = {
  joints: Joints;
  /** How high the hips are over the floor they stand on. */
  hips: number;
};

const phaseOf = (motion: PrevisMotion, seconds: number): number => (((seconds / CLIPS[motion].seconds) % 1) + 1) % 1;
const rad = (degrees: number): number => (degrees * Math.PI) / 180;

export function poseAt(motion: PrevisMotion, seconds: number): Pose {
  const phase = phaseOf(motion, seconds);
  const known = tracksOf(motion);
  const joints = { ...REST };
  for (const channel of CHANNELS) {
    const track = known[channel];
    if (track) joints[channel] = valueAt(track, phase);
  }
  if (motion === "sit") return { joints, hips: SEAT + THIGH_RADIUS };
  // Whichever foot reaches lower carries them, so nobody floats and nobody sinks in.
  const hips = Math.max(...(["L", "R"] as const).map((side) => legOf(joints, side).reach)) + airOf(motion, phase);
  return { joints, hips };
}

function legOf(joints: Joints, side: "L" | "R"): { reach: number; ahead: number } {
  const thigh = rad(joints[`thigh${side}`]);
  const shin = thigh - rad(joints[`knee${side}`]);
  const foot = rad(joints[`foot${side}`]);
  const sole = Math.max(...[-BODY.heel, BODY.toe].map((along) => BODY.ankle * Math.cos(foot) - along * Math.sin(foot)));
  return { reach: BODY.thigh * Math.cos(thigh) + BODY.shin * Math.cos(shin) + sole, ahead: BODY.thigh * Math.sin(thigh) + BODY.shin * Math.sin(shin) };
}

function airOf(motion: PrevisMotion, phase: number): number {
  if (motion !== "jump" || phase <= AIR.from || phase >= AIR.to) return 0;
  const [seconds, u] = [(AIR.to - AIR.from) * CLIPS.jump.seconds, (phase - AIR.from) / (AIR.to - AIR.from)];
  return ((GRAVITY * seconds ** 2) / 2) * u * (1 - u);
}

/** The middle of their head, from where they stand: how high, and how far in front. */
export function headAt(motion: PrevisMotion, seconds: number): { up: number; ahead: number } {
  const { joints, hips } = poseAt(motion, seconds);
  const lean = rad(joints.lean);
  const length = BODY.torso + BODY.neck + BODY.head / 2;
  return { up: hips + length * Math.cos(lean), ahead: length * Math.sin(lean) };
}

const SAMPLES = 120;
let steps: readonly number[] | undefined;

/** How far one step around has brought them after each part of it, by the foot that stands still meanwhile. */
function stepsOf(): readonly number[] {
  if (steps) return steps;
  const legs = Array.from({ length: SAMPLES + 1 }, (_, index) => {
    const { joints } = poseAt("walk", (index / SAMPLES) * WALK.seconds);
    return [legOf(joints, "L"), legOf(joints, "R")] as const;
  });
  let total = 0;
  steps = legs.map((now, index) => {
    const before = legs[index - 1];
    if (before) {
      const side = now[0].reach >= now[1].reach ? 0 : 1;
      total += Math.max(0, before[side].ahead - now[side].ahead);
    }
    return total;
  });
  return steps;
}

/** How far somebody has come by then. Only a walk goes anywhere. */
export function travelAt(motion: PrevisMotion, seconds: number): number {
  if (motion !== "walk") return 0;
  const way = stepsOf();
  const around = Math.floor(seconds / WALK.seconds);
  const place = phaseOf("walk", seconds) * SAMPLES;
  const [from, to] = [way[Math.floor(place)] ?? 0, way[Math.min(SAMPLES, Math.floor(place) + 1)] ?? 0];
  return around * (way.at(-1) ?? 0) + from + (to - from) * (place - Math.floor(place));
}
