// Somebody to stand in for the cast: the jointed figure that artists draw from, on bones that `motion.ts` turns.
import { Bone, Color, type ColorRepresentation, Group, LatheGeometry, MathUtils, Mesh, MeshStandardMaterial, SphereGeometry, SplineCurve, Vector2, type BufferGeometry, type Material } from "three";
import type { PrevisMotion } from "../../../apps/web/src/protocol/index.ts";
import { BODY, poseAt } from "../motion.ts";

const AROUND = 28;
const { degToRad: rad } = MathUtils;

/** A round body along the bone, as wide at each height as it says. */
function turnedBody(profile: readonly (readonly [height: number, radius: number])[], flat = 1): BufferGeometry {
  const [rows, smooth] = [profile.map(([height, radius]) => new Vector2(Math.max(1e-4, radius), height)), profile.length * 5];
  const made = new LatheGeometry(new SplineCurve(rows).getPoints(smooth).map(({ x, y }) => new Vector2(Math.max(1e-4, x), y)), AROUND);
  made.scale(1, 1, flat);
  return made;
}

/** A limb that hangs from its joint, with round ends. */
function limb(length: number, top: number, belly: number, end: number): BufferGeometry {
  const rows: [number, number][] = [];
  for (let step = 0; step <= 6; step++) rows.push([-length - end * 0.55 * Math.cos((step / 6) * (Math.PI / 2)), end * Math.sin((step / 6) * (Math.PI / 2))]);
  rows.push([-length * 0.72, end + (belly - end) * 0.55], [-length * 0.36, belly], [-length * 0.12, top + (belly - top) * 0.3]);
  for (let step = 0; step <= 6; step++) rows.push([top * 0.55 * Math.sin((step / 6) * (Math.PI / 2)), top * Math.cos((step / 6) * (Math.PI / 2))]);
  return turnedBody(rows);
}

const ball = (radius: number, [x, y, z]: readonly [number, number, number] = [1, 1, 1]): BufferGeometry => new SphereGeometry(radius, AROUND, 20).scale(x, y, z);

export type Mannequin = { root: Group; pose: (seconds: number) => void };

export function makeMannequin(motion: PrevisMotion, color: ColorRepresentation = "#c9b494"): Mannequin {
  const skin = new MeshStandardMaterial({ color, roughness: 0.62, metalness: 0 });
  const joint = new MeshStandardMaterial({ color: new Color(color).multiplyScalar(0.36), roughness: 0.5, metalness: 0 });
  const root = new Group();
  const bone = (parent: Bone | Group, x: number, y: number, z = 0): Bone => {
    const made = new Bone();
    made.position.set(x, y, z);
    parent.add(made);
    return made;
  };
  const put = (parent: Bone, geometry: BufferGeometry, material: Material, x = 0, y = 0, z = 0): Mesh => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  const hips = bone(root, 0, 0);
  put(hips, turnedBody([[-0.09, 0.0], [-0.085, 0.07], [-0.05, 0.128], [0.0, 0.152], [0.05, 0.146], [0.09, 0.118], [0.1, 0.0]], 0.74), skin);
  const spine = bone(hips, 0, 0.09);
  put(spine, ball(0.105, [1.06, 0.8, 0.8]), joint, 0, 0.03);
  const chest = bone(spine, 0, 0.05);
  put(chest, turnedBody([[0, 0.0], [0.005, 0.085], [0.05, 0.12], [0.14, 0.148], [0.24, 0.166], [0.31, 0.157], [0.36, 0.115], [0.385, 0.055], [0.39, 0.0]], 0.7), skin);
  const neck = bone(chest, 0, BODY.torso - 0.14);
  put(neck, turnedBody([[-0.03, 0.058], [0.03, 0.047], [0.1, 0.045]]), joint);
  const head = bone(neck, 0, BODY.neck);
  const middle = BODY.head / 2;
  put(head, ball(middle, [0.77, 1, 0.88]), skin, 0, middle);
  // A nose and two eyes say which way they look, also from far away.
  put(head, turnedBody([[-0.028, 0.0], [-0.025, 0.017], [0, 0.012], [0.03, 0.004], [0.034, 0]]), skin, 0, middle - 0.005, 0.099);
  for (const side of [-1, 1]) put(head, ball(0.011, [1, 1.15, 0.5]), joint, side * 0.032, middle + 0.014, 0.0925);

  const arms = ([["L", 1], ["R", -1]] as const).map(([side, away]) => {
    const shoulder = bone(chest, away * BODY.shoulder, BODY.torso - 0.2);
    put(shoulder, ball(0.058), joint);
    put(shoulder, limb(BODY.upperArm - 0.03, 0.05, 0.05, 0.036), skin, 0, -0.02);
    const elbow = bone(shoulder, 0, -BODY.upperArm);
    put(elbow, ball(0.039), joint);
    put(elbow, limb(BODY.forearm - 0.03, 0.037, 0.041, 0.025), skin, 0, -0.02);
    const wrist = bone(elbow, 0, -BODY.forearm);
    put(wrist, ball(0.027), joint);
    put(wrist, ball(0.05, [0.42, 1, 0.8]), skin, 0, -0.055);
    put(wrist, ball(0.05, [0.32, 0.95, 0.72]), skin, 0, -0.115, 0.008);
    put(wrist, ball(0.034, [0.42, 1, 0.42]), skin, -away * 0.004, -0.065, 0.042).rotation.x = -0.5;
    return { side, away, shoulder, elbow };
  });
  const legs = ([["L", 1], ["R", -1]] as const).map(([side, away]) => {
    const thigh = bone(hips, away * BODY.hip, 0);
    put(thigh, ball(0.078), joint);
    put(thigh, limb(BODY.thigh - 0.04, 0.078, 0.079, 0.05), skin, 0, -0.03);
    const knee = bone(thigh, 0, -BODY.thigh);
    put(knee, ball(0.053), joint);
    put(knee, limb(BODY.shin - 0.04, 0.05, 0.056, 0.034), skin, 0, -0.03);
    const ankle = bone(knee, 0, -BODY.shin);
    put(ankle, ball(0.038), joint);
    // From the heel to the toes, flat below.
    put(ankle, ball(0.05, [0.84, 0.84, 1.1]), skin, 0, -BODY.ankle + 0.042, -0.018);
    put(ankle, ball(0.06, [0.78, 0.52, 1.75]), skin, 0, -BODY.ankle + 0.031, 0.075);
    return { side, thigh, knee, ankle };
  });

  return {
    root,
    pose(seconds) {
      const { joints, hips: up } = poseAt(motion, seconds);
      hips.position.y = up;
      hips.rotation.set(0, rad(-joints.turn * 0.35), 0);
      // Half in the waist and half in the chest, so the back bends and doesn't break.
      for (const part of [spine, chest]) part.rotation.set(rad(joints.lean / 2), rad(joints.turn / 2), rad(-joints.tilt / 2));
      neck.rotation.set(rad(joints.nod * 0.3 - joints.lean * 0.3), rad(joints.look * 0.4 - joints.turn * 0.5), 0);
      head.rotation.set(rad(joints.nod * 0.7 - joints.lean * 0.4), rad(joints.look * 0.6 - joints.turn * 0.3), rad(joints.tilt));
      for (const { side, away, shoulder, elbow } of arms) {
        shoulder.rotation.set(rad(-joints[`arm${side}`]), 0, rad(away * joints[`out${side}`]));
        elbow.rotation.set(rad(-joints[`elbow${side}`]), 0, rad(away * joints[`side${side}`]));
      }
      for (const { side, thigh, knee, ankle } of legs) {
        const [forward, bend, foot] = [joints[`thigh${side}`], joints[`knee${side}`], joints[`foot${side}`]];
        thigh.rotation.x = rad(-forward);
        knee.rotation.x = rad(bend);
        ankle.rotation.x = rad(forward - bend - foot);
      }
    },
  };
}
