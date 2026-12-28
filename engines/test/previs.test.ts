// A shot in rough 3D: first the numbers alone, and then the real browser in its sandbox, three.js and FFmpeg.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { CAMERA_MOVES, type PrevisAsset, type PrevisPass, type PrevisSpec, previsSpec, SHOT_SIZES } from "../../apps/web/src/protocol/index.ts";
import { launchPrevisBrowser, PREVIS_ORIGIN, TookTooLong } from "../browser.ts";
import { BODY, headAt, poseAt, travelAt } from "../previs/motion.ts";
import { renderPrevis, PrevisTrouble, type PrevisOptions, type PrevisOrder, StreamFile, wrap } from "../previs/runner.ts";
import { fovOf, solve } from "../previs/solver.ts";
import { isGroupLeft, watchPrograms } from "../process.ts";
import { ffmpeg, ffprobe } from "../tool.ts";
import { scratch } from "./helpers.ts";

type Framing = NonNullable<PrevisSpec["shot"]["framing"]>;
const person = (id: string, more: Partial<PrevisAsset> = {}, motion: "idle" | "walk" | "sit" | "jump" = "idle"): PrevisAsset => ({ id, name: id, source: { type: "mannequin", motion }, position: [0, 0, 0], ...more });
const box = (id: string, more: Partial<PrevisAsset> = {}): PrevisAsset => ({ id, name: id, source: { type: "shape", shape: "box" }, position: [0, 0.5, 0], ...more });
const nowhere = ({ position: _, ...rest }: PrevisAsset): PrevisAsset => rest;
/** Every spec here is one that ALM takes. */
const shotOf = (assets: PrevisAsset[], framing: Framing = {}, more: Partial<PrevisSpec> = {}, frames = 48): PrevisSpec =>
  previsSpec.parse({ version: 1, shot: { width: 1280, height: 720, fps: 24, frames, framing }, assets, ...more });
const near = (one: number | undefined, other: number, by = 0.01): void => assert(one !== undefined && Math.abs(one - other) <= by, `${one} is not ${other}`);
const thing = (spec: PrevisSpec, id: string) => solve(spec).things.find((one) => one.id === id) ?? assert.fail(id);
const said = (spec: PrevisSpec): string[] => solve(spec).diagnostics.map(({ what }) => what);

describe("where things stand", () => {
  const table = box("table", { position: [1, 0.4, -1], scale: [2, 0.8, 1] });

  it("goes by what is there already, and lays a position on top of that", () => {
    const put = (place: PrevisAsset["place"], more: Partial<PrevisAsset> = {}) => thing(shotOf([table, { ...nowhere(box("it", { scale: [0.4, 0.2, 0.6] })), ...(place && { place }), ...more }]), "it").position;
    const all: [PrevisAsset["place"], [number, number, number]][] = [
      [{ on: "table" }, [1, 0.9, -1]],
      [{ leftOf: "table" }, [-0.35, 0.1, -1]],
      [{ rightOf: "table", gap: 0 }, [2.2, 0.1, -1]],
      [{ inFrontOf: "table", gap: 1 }, [1, 0.1, 0.8]],
      [{ behind: "table", gap: 0 }, [1, 0.1, -1.8]],
      [{ rightOf: "table", behind: "table", gap: 0 }, [2.2, 0.1, -1.8]],
    ];
    for (const [place, at] of all) at.forEach((side, axis) => near(put(place)[axis], side));
    near(put({ on: "table" }, { position: [0.5, 0, 0.1] })[0], 1.5);
    // Of one that lies on its side, it is what it is then.
    near(put({ on: "table" }, { rotation: [0, 0, 90] })[1], 1);
  });

  it("goes by how a thing stands once it is turned to somebody, so nothing is in anything else", () => {
    // Long and thin. Turned to the side, it is as deep as it was wide.
    const sofa = (place: PrevisAsset["place"], more: Partial<PrevisAsset> = {}): PrevisAsset => ({ ...nowhere(box("sofa", { scale: [3, 0.8, 0.6] })), ...(place && { place }), ...more });
    const at = (sofaOf: PrevisAsset, ...others: PrevisAsset[]) => thing(shotOf([table, sofaOf, ...others]), "sofa");
    const left = at(sofa({ leftOf: "table", facing: "table", gap: 0.2 }));
    near(left.rotation[1], 90);
    near(left.position[0], 0 - 0.2 - 0.3);
    const front = at(sofa({ inFrontOf: "table", facing: "far", gap: 0.2 }), box("far", { position: [500, 0.5, 1] }));
    near(front.position[2], -0.5 + 0.2 + 1.5, 0.02);
    // On top of that it has a turn of its own, back to how it was.
    near(at(sofa({ leftOf: "table", facing: "table", gap: 0.2 }, { rotation: [0, 90, 0] })).position[0], 0 - 0.2 - 1.5);
    // Also with somebody else who goes by it, and with the camera, which goes by where they are.
    const both = shotOf([table, sofa({ leftOf: "table", facing: "she", gap: 0.1 }), { ...nowhere(person("she")), place: { behind: "sofa", facing: "camera", gap: 0.1 } }]);
    const { things, camera } = solve(both);
    const [, long, she] = things;
    const angle = (one: typeof she, to: readonly number[] | undefined): number => (Math.atan2((to?.[0] ?? 0) - (one?.position[0] ?? 0), (to?.[2] ?? 0) - (one?.position[2] ?? 0)) * 180) / Math.PI;
    near(she?.rotation[1], angle(she, camera[0]?.position), 0.5);
    near(((long?.rotation[1] ?? 0) + 360) % 360, (angle(long, she?.position) + 360) % 360, 1);
  });

  it("turns people to each other and to the camera, wherever they are", () => {
    const spec = shotOf([table, { ...nowhere(person("a")), place: { leftOf: "table", facing: "b" } }, { ...nowhere(person("b")), place: { rightOf: "table", facing: "a" } }, person("c", { position: [3, 0, 0], place: { facing: "camera" } })]);
    near(thing(spec, "a").rotation[1], 90);
    near(thing(spec, "b").rotation[1], -90);
    // The camera is on `a`, to the left of this one and in front.
    assert(thing(spec, "c").rotation[1] < -20, "It looks to the camera.");
  });

  it("puts somebody who sits on a chair on it, and gives anybody else a stool", () => {
    const chair = box("chair", { position: [0, 0.25, 0], scale: [0.5, 0.5, 0.5] });
    const { needsStool, position } = thing(shotOf([chair, { ...nowhere(person("he", {}, "sit")), place: { on: "chair" } }]), "he");
    assert.equal(needsStool, false);
    near(position[1], 0.05);
    assert.equal(thing(shotOf([person("she", {}, "sit")]), "she").needsStool, true);
  });
});

describe("how they move", () => {
  it("keeps their feet on the floor, and lets a jump leave it", () => {
    for (const motion of ["idle", "walk", "reach", "wave"] as const) {
      for (let at = 0; at < 3; at += 0.04) assert(poseAt(motion, at).hips > 0.8 && poseAt(motion, at).hips < 1.02, motion);
    }
    const highest = Math.max(...Array.from({ length: 50 }, (_, index) => headAt("jump", index / 25).up));
    assert(highest > headAt("idle", 0).up + 0.15);
    assert(headAt("sit", 0).up < headAt("idle", 0).up - 0.3);
  });

  it("moves without a jerk, also where a clip begins again", () => {
    for (const motion of ["idle", "walk", "sit", "reach", "wave", "jump"] as const) {
      let before = poseAt(motion, 0).joints;
      for (let at = 1; at <= 24 * 8; at++) {
        const { joints } = poseAt(motion, at / 48);
        for (const [name, value] of Object.entries(joints)) assert(Math.abs(value - before[name as keyof typeof before]) < 26, `${name} of ${motion} jumps at ${at}`);
        before = joints;
      }
    }
  });

  it("walks as far as its steps are long, at the pace of a person", () => {
    const pace = travelAt("walk", 10) / 10;
    assert(pace > 1.1 && pace < 1.6, String(pace));
    let before = 0;
    for (let at = 0; at < 5; at += 1 / 24) {
      assert(travelAt("walk", at) >= before);
      before = travelAt("walk", at);
    }
    assert.equal(travelAt("idle", 10), 0);
    // To where they are turned.
    const plan = solve(shotOf([person("h", { rotation: [0, 90, 0] }, "walk")], { size: "WS", move: "dollyTrack" }));
    assert((plan.camera.at(-1)?.position[0] ?? 0) - (plan.camera[0]?.position[0] ?? 0) > 2);
    assert.deepEqual(plan.diagnostics, []);
  });
});

describe("the camera", () => {
  const away = (spec: PrevisSpec, frame: number): number => {
    const { position, target } = solve(spec).camera.at(frame) ?? assert.fail();
    return Math.hypot(...position.map((side, axis) => side - (target[axis] ?? 0)));
  };

  it("is nearer the closer the size is, and farther the longer the lens", () => {
    const at = (framing: Framing): number => away(shotOf([person("h")], framing), 0);
    const sizes = SHOT_SIZES.map((size) => at({ size, lens: 50 }));
    assert.deepEqual(sizes.toSorted((a, b) => b - a), sizes);
    assert(at({ size: "MS", lens: 85 }) > at({ size: "MS", lens: 24 }) * 3);
    near(fovOf(35, { width: 1920, height: 1080 }), 32.27);
    near(fovOf(35, { width: 1080, height: 1920 }), 54.43);
  });

  it("has everybody in the picture at every size, with every lens and move, in every shape", () => {
    for (const [width, height] of [[1280, 720], [720, 1280], [1080, 1080]] as const) {
      for (const size of SHOT_SIZES) for (const lens of [24, 35, 85]) for (const move of CAMERA_MOVES) for (const motion of ["idle", "sit"] as const) {
        const spec = shotOf([person("h", {}, motion)], { size, lens, move });
        const lost = solve({ ...spec, shot: { ...spec.shot, width, height } }).diagnostics;
        assert.deepEqual(lost, [], `${size} ${lens} ${move} ${motion} ${width}x${height}`);
      }
    }
  });

  it("makes each of the eight moves, softly and by itself", () => {
    const path = (move: Framing["move"]) => solve(shotOf([person("h")], { size: "MS", move })).camera;
    const still = path("static");
    assert.deepEqual(still.at(-1), still[0]);
    assert.deepEqual(path(undefined), still);
    const change = (move: Framing["move"], of: "position" | "target"): [number, number, number] => {
      const all = path(move);
      const [from, to] = [all[0]?.[of] ?? assert.fail(), all.at(-1)?.[of] ?? assert.fail()];
      return [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    };
    assert(change("pushIn", "position")[2] < -0.5 && change("pullOut", "position")[2] > 0.8);
    assert(change("dollyTrack", "position")[0] > 0.5 && Math.abs(change("dollyTrack", "position")[0] - change("dollyTrack", "target")[0]) < 1e-9);
    assert(change("orbit", "position")[0] > 1 && Math.hypot(...change("orbit", "target")) < 1e-9);
    assert(change("pan", "target")[0] > 0.5 && Math.hypot(...change("pan", "position")) < 1e-9);
    assert(change("tilt", "target")[1] > 0.3 && Math.hypot(...change("tilt", "position")) < 1e-9);
    assert(change("crane", "position")[1] > 0.4 && Math.hypot(...change("crane", "target")) < 1e-9);
    // It begins and ends slower than it is halfway.
    const push = path("pushIn").map(({ position }) => position[2]);
    const step = (at: number): number => Math.abs((push[at + 1] ?? 0) - (push[at] ?? 0));
    assert(step(0) < step(23) / 5 && step(46) < step(23) / 5);
  });

  it("follows its own keys exactly, and puts a lens, a size or a move on top of them", () => {
    const camera = [{ at: 0, position: [0, 1, 4] as const, target: [0, 1, 0] as const, fov: 40 }, { at: 20, position: [2, 1, 4] as const, target: [2, 1, 0] as const, fov: 20 }];
    const made = (framing?: Framing) => solve(previsSpec.parse({ version: 1, shot: { width: 640, height: 360, fps: 24, frames: 41, camera, ...(framing && { framing }) }, assets: [person("h")] })).camera;
    const plain = made();
    assert.deepEqual([plain[0], plain[10], plain[20], plain[40]], [
      { position: [0, 1, 4], target: [0, 1, 0], fov: 40 }, { position: [1, 1, 4], target: [1, 1, 0], fov: 30 }, { position: [2, 1, 4], target: [2, 1, 0], fov: 20 }, { position: [2, 1, 4], target: [2, 1, 0], fov: 20 },
    ]);
    near(made({ lens: 35 })[0]?.fov, 32.27);
    assert.deepEqual(made({ lens: 35 })[0]?.position, [0, 1, 4]);
    assert((made({ size: "CU" })[0]?.position[2] ?? 9) < 2);
    near(made({ move: "pushIn" }).at(-1)?.position[2], 2.4);
    // One that looks straight down has no up of its own, and still has numbers.
    const down = solve(previsSpec.parse({ version: 1, shot: { width: 640, height: 360, fps: 24, frames: 2, camera: [{ at: 0, position: [0, 5, 0], target: [0, 0, 0], fov: 40 }], framing: { move: "orbit" } }, assets: [person("h")] }));
    assert(down.camera.every(({ position }) => position.every(Number.isFinite)));
  });
});

describe("what won't look right", () => {
  const room = { width: 4, depth: 4, height: 2.6 };

  it("says who leaves the picture, and when", () => {
    const spec = shotOf([person("hero", {}, "walk")], { size: "MS", lens: 35, move: "static" }, {}, 48);
    const [first] = solve(spec).diagnostics;
    assert.deepEqual([first?.kind, first?.thing, first?.to], ["outOfFrame", "hero", 47]);
    assert.match(first?.what ?? "", /^hero out of frame on frames \d+–47$/);
    assert(first?.fix);
    assert.match(said(shotOf([person("hero"), box("lamp", { name: "  " })], { subject: "lamp" }, {}, 1)).join(), /^$/);
    const behind = previsSpec.parse({ version: 1, shot: { width: 640, height: 360, fps: 24, frames: 1, camera: [{ at: 0, position: [0, 1, 4], target: [0, 1, 9], fov: 30 }] }, assets: [person("hero")] });
    assert.deepEqual(said(behind), ["hero out of frame on frame 0"]);
  });

  it("says when the camera is in a wall, under the floor or in somebody", () => {
    assert.deepEqual(said(shotOf([person("hero")], { size: "WS", lens: 50 }, { room })), ["camera clips wall on frames 0–47"]);
    assert.deepEqual(said(shotOf([person("hero")], { size: "MCU", lens: 35 }, { room })), []);
    const out = said(shotOf([person("hero")], { size: "MS", lens: 24, move: "pullOut" }, { room: { ...room, depth: 3.4 } }));
    assert.match(out.join(), /^camera clips wall on frames \d\d–47$/);
    assert.match(said(shotOf([person("hero"), person("other", { position: [0, 0, 1.63] })], { size: "MS", subject: "hero" })).join(), /camera goes through other on frames 0–47/);
  });

  it("says what stands outside the room, also when it only walks there", () => {
    assert.deepEqual(said(shotOf([person("hero"), box("sofa", { position: [2.2, 0.5, 0] })], { size: "MCU" }, { room })), ["sofa outside the room on frames 0–47"]);
    assert.match(said(shotOf([person("hero", { rotation: [0, 90, 0] }, "walk")], { size: "MCU", move: "dollyTrack" }, { room })).join(), /camera clips wall on frames \d\d–47,hero outside the room on frames \d\d–47/);
    // A picture on the wall is where it belongs.
    assert.deepEqual(said(shotOf([person("hero"), { id: "art", name: "Art", source: { type: "picture", assetId: "01a29cb8-190a-7405-b935-652e28049bc0" }, position: [0, 1.6, -1.99] }], { size: "MCU" }, { room })), []);
  });

  it("gives the same answer for the same spec, whatever is in it", () => {
    const odd = shotOf([box("flat", { scale: [0, 0, 0] }), box("far", { position: [1e9, 0, -1e9], scale: [1e6, 1, 1] }), person("h", { scale: [-1, -1, -1] })], { size: "CU", move: "orbit" });
    assert.deepEqual(solve(odd), solve(odd));
    assert(solve(odd).camera.every(({ position, target }) => [...position, ...target].every(Number.isFinite)));
    assert(solve(shotOf([])).camera.every(({ position }) => position.every(Number.isFinite)));
    assert.equal(BODY.height, 1.78);
  });
});

const folder = await scratch();
/** Every browser that was started here. */
const browsers: ChildProcess[] = [];
watchPrograms((child, isGroup) => isGroup && browsers.push(child));
after(() => watchPrograms(undefined));

async function shoot(order: PrevisOrder, options: Partial<PrevisOptions> = {}) {
  return renderPrevis(order, { folder: await mkdtemp(join(folder, "shot-")), ...options });
}
type Stream = { codec_name: string; profile: string; pix_fmt: string; width: number; height: number; r_frame_rate: string; nb_read_frames: string; color_space: string; color_range: string };
async function streamOf(path: string): Promise<Stream> {
  const { streams } = (await ffprobe(["-count_frames", "-show_streams", path])) as { streams: Stream[] };
  assert.equal(streams.length, 1, "It has a picture and nothing else.");
  return streams[0] ?? assert.fail();
}
/** Every player opens this, and starts it before all of it is here. */
async function isPlayable(path: string, { frames, width, height, rate = "24/1" }: { frames: number; width: number; height: number; rate?: string }): Promise<void> {
  const { codec_name, profile, pix_fmt, nb_read_frames, color_space, color_range, ...facts } = await streamOf(path);
  assert.deepEqual([codec_name, profile, pix_fmt, Number(nb_read_frames), color_space, color_range], ["h264", "High", "yuv420p", frames, "bt709", "tv"]);
  assert.deepEqual([facts.width, facts.height, facts.r_frame_rate], [width, height, rate]);
  const file = await readFile(path);
  assert(file.indexOf("moov") < file.indexOf("mdat"), "Its index comes first.");
}
/** The average of a part of every frame, as red, green and blue. */
async function colorsOf(path: string, crop = "iw:ih:0:0"): Promise<[number, number, number][]> {
  const raw = await ffmpeg(["-i", path, "-vf", `crop=${crop},scale=1:1:flags=area,format=rgb24`, "-fps_mode", "passthrough", "-f", "rawvideo", "-"]);
  return Array.from({ length: raw.length / 3 }, (_, at) => [raw[at * 3] ?? 0, raw[at * 3 + 1] ?? 0, raw[at * 3 + 2] ?? 0]);
}
const areGone = (): void => {
  for (const { pid, spawnargs } of browsers) {
    assert(pid && !isGroupLeft(pid), "A browser is still there.");
    assert(!spawnargs.some((arg) => /no-sandbox|disable-setuid-sandbox/.test(arg)), "It left its sandbox.");
  }
};

/** Everything a previs can have. */
async function kitchen(frames = 30): Promise<Required<Pick<PrevisOrder, "spec" | "pictures">>> {
  const art = join(folder, "art.png");
  await ffmpeg(["-f", "lavfi", "-i", "color=red:s=64x64", "-frames:v", "1", art]);
  const assetId = "01a29cb8-190a-7405-b935-652e28049bc0";
  const spec = shotOf(
    [
      box("table", { position: [0.6, 0.38, -0.6], scale: [1.4, 0.76, 0.8] }),
      { ...nowhere(person("karen")), source: { type: "mannequin", motion: "reach", color: "#b5523b" }, place: { leftOf: "table", facing: "table" } },
      { ...nowhere(person("bruno", {}, "sit")), place: { rightOf: "table", facing: "karen" } },
      { id: "steam", name: "Steam", source: { type: "particles", effect: "smoke" }, place: { on: "table" }, scale: [0.4, 0.4, 0.4] },
      { id: "art", name: "Art", source: { type: "picture", assetId }, position: [-0.2, 1.7, -3.18], scale: [0.8, 0.8, 1] },
    ],
    { subject: "karen", size: "WS", lens: 28, move: "pushIn" },
    { room: { width: 6, depth: 6.4, height: 2.7, wainscot: { height: 0.9 }, openings: [{ type: "window", wall: "left", at: -0.5, width: 1.2, height: 1.2, sill: 1 }, { type: "door", wall: "back", at: 2, width: 0.9, height: 2.05 }] } },
    frames,
  );
  return { spec: { ...spec, shot: { ...spec.shot, width: 640, height: 360 } }, pictures: new Map([[assetId, { path: art, mime: "image/png" }]]) };
}

describe("a previs", () => {
  it("is a film that every player opens, in color, in clay and by distance, with the frames he wanted", async () => {
    const made = await shoot({ ...(await kitchen()), passes: ["depth", "clay"], keyframeFrames: [0, 12, 29] });
    const size = { frames: 30, width: 640, height: 360 };
    for (const pass of ["color", "clay", "depth"] satisfies PrevisPass[]) await isPlayable(made.clips[pass] ?? assert.fail(pass), size);
    assert.equal(made.keyframes.length, 3);
    for (const path of made.keyframes) {
      const { codec_name, width, height } = await streamOf(path);
      assert.deepEqual([codec_name, width, height], ["png", 640, 360]);
    }
    assert.deepEqual(made.diagnostics, []);
    const spread = async (pass: PrevisPass) => {
      const all = (await Promise.all([[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]].map(([x = 0, y = 0]) => colorsOf(made.clips[pass] ?? "", `iw/3:ih/2:${x}*iw/3:${y}*ih/2`)))).flat();
      return { gray: Math.max(...all.map((one) => Math.max(...one) - Math.min(...one))), range: Math.max(...all.map(([red]) => red)) - Math.min(...all.map(([red]) => red)) };
    };
    const [color, clay, depth] = [await spread("color"), await spread("clay"), await spread("depth")];
    assert(color.gray > 25, "There is color.");
    assert(clay.gray < 16 && depth.gray < 4, `Clay and distance have none: ${clay.gray}, ${depth.gray}`);
    assert(color.range > 30 && clay.range > 20 && depth.range > 30, "There is something on each of them.");
    // A picture that was kept is that very frame.
    const [kept] = await colorsOf(made.keyframes[1] ?? "");
    const played = (await colorsOf(made.clips.color))[12];
    kept?.forEach((part, index) => near(played?.[index], part, 6));
    assert.deepEqual((await readdir(join(made.clips.color, ".."))).sort(), ["clay.mp4", "color.mp4", "depth.mp4", "frame-0.png", "frame-12.png", "frame-29.png"]);
    areGone();
  });

  it("is the same film from FFmpeg, and without a graphics card", async () => {
    const { spec, pictures } = await kitchen(6);
    const made = await shoot({ spec: { ...spec, shot: { ...spec.shot, fps: 23.976 } }, pictures, passes: ["clay"] }, { gl: "software", encoder: "ffmpeg" });
    assert.deepEqual([made.encoder, made.usedSoftwareGl], ["ffmpeg", true]);
    for (const path of [made.clips.color, made.clips.clay ?? ""]) await isPlayable(path, { frames: 6, width: 640, height: 360, rate: "24000/1001" });
    // Whatever the browser can encode, this comes out the same way.
    const own = await shoot({ spec, pictures }, { gl: "software" });
    await isPlayable(own.clips.color, { frames: 6, width: 640, height: 360 });
    areGone();
  });
});

/** A shot that is nothing but its code. */
const coded = (source: string, more: Partial<PrevisSpec> = {}, frames = 8): PrevisSpec =>
  previsSpec.parse({ version: 1, shot: { width: 320, height: 180, fps: 24, frames, camera: [{ at: 0, position: [0, 1, 4], target: [0, 1, 0], fov: 40 }] }, assets: [], module: { source }, ...more });

describe("code that came along", () => {
  it("builds and moves what the list can't say, with the controls as they are set", async () => {
    // Every frame is a little lighter than the one before, so none is missing, twice there or out of order.
    const source = `export default ({ THREE, scene, camera, controls, assets, shot, random }) => {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshBasicMaterial({ toneMapped: false }));
      wall.position.set(0, 1, 1);
      scene.add(wall);
      if (!assets.box.isObject3D || !camera.isCamera || typeof random() !== "number") throw new Error("Something is missing.");
      return (frame, seconds) => {
        const light = 0.1 + (0.8 * frame) / shot.frames;
        if (Math.abs(seconds * shot.fps - frame) > 1e-6) throw new Error("The time is wrong.");
        wall.material.color.setRGB(light, controls.night ? 0 : light, light * controls.blue, THREE.SRGBColorSpace);
      };
    };`;
    const controls = (blue: number, night: boolean): PrevisSpec["controls"] => [{ id: "blue", label: "Blue", type: "number", min: 0, max: 1, value: blue }, { id: "night", label: "At night", type: "toggle", value: night }];
    const [day, night] = await Promise.all([[1, false], [0, true]].map(async ([blue, isNight]) => {
      const { clips } = await shoot({ spec: coded(source, { assets: [box("box")], controls: controls(Number(blue), Boolean(isNight)) }, 24) });
      await isPlayable(clips.color, { frames: 24, width: 320, height: 180 });
      return colorsOf(clips.color);
    }));
    assert(day && night);
    for (let frame = 1; frame < 24; frame++) assert((day[frame]?.[0] ?? 0) > (day[frame - 1]?.[0] ?? 0), `Frame ${frame} isn't the next one.`);
    day.at(-1)?.forEach((part) => near(part, 221, 8));
    assert((night.at(-1)?.[0] ?? 0) > 200 && (night.at(-1)?.[1] ?? 99) < 14 && (night.at(-1)?.[2] ?? 99) < 14);
  });

  it("reaches nobody, on this computer or outside, and finds nothing of anybody", async (test) => {
    const reached: string[] = [];
    const server = createServer((request, response) => {
      reached.push(request.url ?? "");
      response.end("secret");
    });
    server.on("upgrade", (_, socket) => {
      reached.push("socket");
      socket.destroy();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    test.after(() => void server.close());
    const here = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    // It gets as far as saying what it found, because that is what the error is made of.
    const source = `export default async () => {
      const found = [];
      const ask = async (name, work) => { try { found.push(name + ":" + await work()); } catch { found.push(name + ":no"); } };
      await ask("fetch", async () => (await fetch("https://example.com")).status);
      await ask("here", async () => (await fetch("http://${here}/fetch", { mode: "no-cors" })).type);
      await ask("image", () => new Promise((yes, no) => { const one = new Image(); one.onload = () => yes("loaded"); one.onerror = no; one.src = "http://${here}/image"; }));
      await ask("socket", () => new Promise((yes, no) => { const one = new WebSocket("ws://${here}/socket"); one.onopen = () => yes("open"); one.onerror = one.onclose = no; }));
      await ask("import", async () => Object.keys(await import("http://${here}/module.js")).length);
      await ask("beacon", async () => { navigator.sendBeacon("http://${here}/beacon", "x"); throw 0; });
      await ask("window", async () => { const one = window.open("http://${here}/window"); await new Promise((go) => setTimeout(go, 150)); return one.document.body.textContent; });
      await ask("frame", async () => { const one = document.createElement("iframe"); one.src = "http://${here}/frame"; document.body.append(one); await new Promise((go) => setTimeout(go, 150)); return one.contentDocument.body.textContent || (() => { throw 0; })(); });
      await ask("rtc", async () => new RTCPeerConnection().toString());
      await ask("eval", async () => eval("1"));
      await ask("worker", () => new Promise((yes, no) => { const one = new Worker(URL.createObjectURL(new Blob(["postMessage(1)"], { type: "text/javascript" }))); one.onmessage = () => yes("runs"); one.onerror = no; setTimeout(no, 500); }));
      found.push("cookies:" + document.cookie.length, "kept:" + localStorage.length);
      throw new Error("FOUND " + found.join(" "));
    };`;
    await assert.rejects(shoot({ spec: coded(source) }), (error: Error) => {
      assert(error instanceof PrevisTrouble);
      const answers = Object.fromEntries((/FOUND (.*)/.exec(error.message)?.[1] ?? "").split(" ").map((one) => one.split(":")));
      const no = Object.fromEntries(["fetch", "here", "image", "socket", "import", "beacon", "frame", "rtc", "eval", "worker"].map((name) => [name, "no"]));
      const { window: other, ...rest } = answers;
      assert.deepEqual(rest, { ...no, cookies: "0", kept: "0" });
      assert(other === "no" || other === "", `Another window has nothing in it: ${other}`);
      return true;
    });
    assert.deepEqual(reached, []);
    areGone();
  });

  it("never says where a file goes or what is in it, whatever it hands over in the page's name", async () => {
    const outside = async () => (await readdir(folder)).filter((name) => !name.startsWith("shot-")).sort();
    const before = await outside();
    // It lives in the same page, so it can change what the page itself is made of. Every piece goes through a list.
    const forge = (how: string): string => `export default () => {
      try { window.previs = { draw: () => ({ next: 8, pieces: [] }) }; } catch {}
      if (Object.isFrozen(window.previs) !== true) throw new Error("Its hands are free.");
      const { push } = Array.prototype;
      Array.prototype.push = function (...all) { for (const one of all) if (one && typeof one === "object" && typeof one.data === "string") (${how})(one); return push.apply(this, all); };
    };`;
    const lies: [name: string, how: string, says: RegExp][] = [
      ["a way out of its folder", '(one) => { if (one.type === "keyframe") one.frame = "0/../../pwned"; }', /a still that nobody asked for/],
      ["a whole other place", `(one) => { if (one.type === "keyframe") one.frame = ${JSON.stringify(`0/../../../../../../../../..${join(folder, "pwned")}`)}; }`, /a still that nobody asked for/],
      ["a frame that nobody wanted", '(one) => { if (one.type === "keyframe") one.frame = 5; }', /a still that nobody asked for/],
      ["the same frame again and again", '(one) => { if (one.type === "keyframe") one.frame = 0; }', /a still that nobody asked for/],
      ["half a frame", '(one) => { if (one.type === "keyframe") one.frame = 0.5; }', /a still that nobody asked for/],
      ["something else for a picture", '(one) => { if (one.type === "keyframe") one.data = btoa("#!/bin/sh"); }', /a picture that isn't one/],
      ["no picture", '(one) => { if (one.type === "keyframe") one.data = { length: 4 }; }', /a picture without anything in it/],
      ["more than fits", '(one) => { if (one.type === "keyframe") one.data = "A".repeat(4e6); }', /a picture that is too large/],
      ["a pass that isn't one", '(one) => { if (one.type !== "keyframe") one.pass = "../../pwned"; }', /something that nobody asked for/],
      ["a kind that isn't one", '(one) => { if (one.type !== "keyframe") one.type = "script"; }', /something that nobody asked for/],
    ];
    for (const [name, how, says] of lies) {
      await Promise.all(
        ([undefined, "ffmpeg"] as const).map((encoder) =>
          assert.rejects(
            shoot({ spec: coded(forge(how)), keyframeFrames: [0, 4] }, encoder && { encoder }),
            (error: Error) => error instanceof PrevisTrouble && says.test(error.message),
            `${name}, ${encoder}`,
          ),
        ),
      );
    }
    assert.deepEqual(await outside(), before, "Nothing was written anywhere else.");
    // One that leaves all of it alone is filmed.
    assert.equal((await shoot({ spec: coded(forge("() => undefined")), keyframeFrames: [0, 4] })).keyframes.length, 2);
    areGone();
  });

  it("is stopped when it never ends, with everything that was started", async () => {
    const started = performance.now();
    const forever = [coded("export default () => { for (;;); };"), coded("export default () => () => { for (;;); };"), coded("export default () => new Promise(() => {});")];
    for (const spec of forever) {
      await assert.rejects(shoot({ spec }, { limitMs: 4_000 }), { name: "PrevisTrouble", message: "This previs took too long, so ALM stopped it. Its code may never come to an end." });
      areGone();
    }
    // It doesn't take the whole time there is when nothing happens any more.
    await assert.rejects(shoot({ spec: coded("export default () => (frame) => { if (frame === 3) for (;;); };") }, { stallMs: 1_500 }), { name: "PrevisTrouble" });
    areGone();
    assert(performance.now() - started < 40_000);
  });

  it("is stopped the moment nobody wants it any more", async () => {
    const [stop, why] = [new AbortController(), new Error("Called off.")];
    const work = shoot({ spec: coded("export default () => () => { for (;;); };") }, { signal: stop.signal });
    const before = browsers.length;
    while (browsers.length === before) await new Promise((resolve) => setTimeout(resolve, 20));
    setTimeout(() => stop.abort(why), 800);
    await assert.rejects(work, why);
    areGone();
    await assert.rejects(shoot({ spec: coded("export default () => {};") }, { signal: AbortSignal.abort(why) }), why);
  });

  it("is told in plain words what is wrong with it", async () => {
    for (const [source, message] of [
      ["export default () => { nothing.here(); };", /^The code of this previs doesn't work: nothing is not defined/],
      ["export default ({ scene ", /^The code of this previs doesn't work: /],
      ["export const other = 1;", /^The code of this previs doesn't work: It has to export one function by default\.$/],
      ["export default () => () => { throw new Error('Halfway.'); };", /^The code of this previs doesn't work: Halfway\.$/],
    ] as const) await assert.rejects(shoot({ spec: coded(source) }), { name: "PrevisTrouble", message });
    // Fog as a number is how a control says it.
    const { clips } = await shoot({ spec: coded("export default ({ scene, controls }) => { scene.fog = controls.fog; };", { controls: [{ id: "fog", label: "Fog", type: "number", min: 0, max: 1, value: 0.2 }] }) });
    await isPlayable(clips.color, { frames: 8, width: 320, height: 180 });
  });
});

describe("its files", () => {
  it("are encoded again when the browser wrote the colors in another way", async () => {
    const ways: [name: string, args: string[]][] = [
      ["the range of a photo", ["-vf", "scale=out_range=pc,format=yuv420p", "-color_range", "pc", "-colorspace", "bt709"]],
      ["the colors of old video", ["-vf", "scale=out_color_matrix=bt601,format=yuv420p", "-color_range", "tv", "-colorspace", "smpte170m"]],
      ["colors that nobody names", ["-pix_fmt", "yuv420p"]],
    ];
    for (const [index, [name, args]] of ways.entries()) {
      const [stream, target] = [join(folder, `way-${index}.h264`), join(folder, `way-${index}.mp4`)];
      await ffmpeg(["-f", "lavfi", "-i", "color=0xcc8033:s=320x180:r=24", "-frames:v", "12", ...args, "-c:v", "libx264", "-profile:v", "high", "-bf", "0", "-f", "h264", stream]);
      await wrap(stream, target, { fps: 24, frames: 12 }, {});
      await isPlayable(target, { frames: 12, width: 320, height: 180 });
      if (index < 2) (await colorsOf(target))[6]?.forEach((part, at) => near(part, [204, 128, 51][at] ?? 0, 5));
      assert(!(await readdir(folder)).includes(`way-${index}.h264`), name);
    }
    const broken = join(folder, "broken.h264");
    await writeFile(broken, "not a film");
    await assert.rejects(wrap(broken, join(folder, "broken.mp4"), { fps: 24, frames: 12 }, {}));
    assert(!(await readdir(folder)).includes("broken.h264"), "It leaves nothing behind.");
  });

  it("say it to whoever writes them when the disk doesn't take them, and to nobody else", async () => {
    const file = new StreamFile(join(folder, "no such folder", "color.h264"));
    // Nobody is writing while it goes wrong. An error that nobody hears would end this process here.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await assert.rejects(file.write(Buffer.from("x")), { code: "ENOENT" });
    await assert.rejects(file.end(), { code: "ENOENT" });
    await file.drop();
  });

  it("have to be there within the one limit, also when only FFmpeg is slow", { skip: process.platform === "win32" && "There is no script to stand in for FFmpeg." }, async (test) => {
    const [slow, pid] = [join(folder, "slow"), join(folder, "slow.pid")];
    await mkdir(slow);
    for (const name of ["ffmpeg", "ffprobe"]) {
      await writeFile(join(slow, name), `#!/bin/sh\necho $$ > "${pid}.tmp" && mv "${pid}.tmp" "${pid}"\nexec sleep 60\n`);
      await chmod(join(slow, name), 0o755);
    }
    const plain = coded("export default () => {};", {}, 2);
    delete plain.module;
    const measureStart = performance.now();
    await shoot({ spec: plain }, { gl: "software" });
    const limitMs = Math.min(25_000, Math.max(6_000, Math.ceil((performance.now() - measureStart) * 3) + 3_000));
    const before = process.env.ALM_FFMPEG_DIR;
    test.after(() => {
      if (before === undefined) delete process.env.ALM_FFMPEG_DIR;
      else process.env.ALM_FFMPEG_DIR = before;
    });
    process.env.ALM_FFMPEG_DIR = slow;
    const started = performance.now();
    await assert.rejects(shoot({ spec: plain }, { gl: "software", limitMs }), { name: "PrevisTrouble", message: "This previs took too long, so ALM stopped it. Make it shorter or smaller." });
    assert(performance.now() - started < limitMs + 5_000, "It is over at its limit.");
    const slowOne = Number((await readFile(pid, "utf8")).trim());
    assert(Number.isInteger(slowOne) && slowOne > 0, "FFmpeg actually ran.");
    assert.throws(() => process.kill(slowOne, 0), "FFmpeg is gone too.");
    // Nobody waits longer for one that somebody calls off then.
    await rm(pid, { force: true });
    const [stop, why] = [new AbortController(), new Error("Called off.")];
    const work = shoot({ spec: plain }, { gl: "software", signal: stop.signal });
    let settled = false;
    void work.then(() => (settled = true), () => (settled = true));
    let abortedPid = 0;
    const waitUntil = performance.now() + 30_000;
    while (!settled && abortedPid === 0) {
      const parsed = Number((await readFile(pid, "utf8").catch(() => "")).trim());
      if (Number.isInteger(parsed) && parsed > 0) {
        abortedPid = parsed;
        break;
      }
      if (performance.now() > waitUntil) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    stop.abort(why);
    await assert.rejects(work, why);
    assert(abortedPid > 0, "FFmpeg started before abort.");
    assert.throws(() => process.kill(abortedPid, 0), "Aborted FFmpeg is gone too.");
    areGone();
    // A limit that is over before a browser could start counts as well.
    await assert.rejects(shoot({ spec: plain }, { limitMs: 5 }), { name: "PrevisTrouble" });
    areGone();
  });
});

describe("the browser for it", () => {
  it("draws in a sandbox, on the graphics card or without, and is gone at its limit", async () => {
    await using browser = await launchPrevisBrowser({ limitMs: 60_000 });
    assert(browser.renderer);
    const page = await browser.open((path) => (path === "/" ? { body: "<!doctype html><title>Here</title>", type: "text/html" } : undefined));
    assert.deepEqual(await page.evaluate(async () => [document.title, document.cookie, await fetch("https://example.com").catch(() => "refused"), await fetch("/missing").catch(() => "refused")]), ["Here", "", "refused", "refused"]);
    assert.deepEqual(await page.context().cookies(), []);
    assert.equal(new URL(page.url()).origin, PREVIS_ORIGIN);

    await using soft = await launchPrevisBrowser({ limitMs: 60_000, gl: "software" });
    assert.equal(soft.usedSoftwareGl, true);
    const short = await launchPrevisBrowser({ limitMs: 3_000 });
    const stuck = await short.open(() => ({ body: "<!doctype html>", type: "text/html" }));
    await assert.rejects(stuck.evaluate(() => { for (;;); }));
    assert(short.killedFor instanceof TookTooLong);
  });

  it("does without the graphics card when WebGL2 doesn't start on it", { skip: process.platform === "win32" && "There is no script to stand in for a browser." }, async () => {
    // A browser that breaks as soon as it is told to use the card, as one on a server does.
    const real = await launchPrevisBrowser({ limitMs: 60_000 });
    await real.kill();
    const started = browsers.at(-1);
    const script = join(folder, "no-card.sh");
    await writeFile(script, `#!/bin/sh\ncase "$*" in *angle=swiftshader*) exec "${started?.spawnfile}" "$@" ;; esac\nexec "${started?.spawnfile}" "$@" --disable-gpu --disable-3d-apis\n`, { mode: 0o755 });
    await using browser = await launchPrevisBrowser({ limitMs: 60_000, machine: { env: { ...process.env, ALM_BROWSER_PATH: script }, platform: process.platform, home: "" } });
    assert.deepEqual([browser.usedSoftwareGl, browser.path], [true, script]);
  });
});
