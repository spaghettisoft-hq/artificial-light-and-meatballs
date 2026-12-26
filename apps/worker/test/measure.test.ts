// What can be measured in a take without asking anybody, on clips that FFmpeg makes up.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ffmpeg } from "../../../engines/tool.ts";
import type { PrevisSpec, Recipe } from "../../web/src/protocol/index.ts";
import { type Flaw, heardFlaw, linesAsked, measureTake, type Subject } from "../src/shoot/measure.ts";

const { signal } = new AbortController();
let folder = "";
before(async () => void (folder = await mkdtemp(join(tmpdir(), "alm-measure-"))));
after(() => rm(folder, { recursive: true, force: true }));

let made = 0;
/** A noisy picture that the camera goes over, or that stands still. */
const WIDE = "mandelbrot=s=1600x900:r=24:start_scale=0.8:end_scale=0.8:end_pts=1";
const PAN = "crop=640:360:x='n*12':y=200";
const STILL = "crop=640:360:x=300:y=200";
async function clip(filter: string, { seconds = 2, rate = 24, source = WIDE }: { seconds?: number; rate?: number; source?: string } = {}): Promise<string> {
  const path = join(folder, `clip-${++made}.mp4`);
  await ffmpeg(["-f", "lavfi", "-i", source, "-vf", `trim=end_frame=1,loop=loop=-1:size=1,setpts=N/24/TB,${filter},fps=${rate}`, "-t", String(seconds), "-pix_fmt", "yuv420p", "-preset", "ultrafast", path]);
  return path;
}
const flawsOf = (path: string, more: Partial<Subject> = {}): Promise<Flaw[]> => measureTake({ original: path, proxy: path, frames: 48, fps: 24, seconds: 2, filmFps: 24, signal, ...more });
const spec = (move: NonNullable<PrevisSpec["shot"]["framing"]>["move"]): PrevisSpec => ({ version: 1, shot: { width: 640, height: 360, fps: 24, frames: 48, ...(move && { framing: { move } }) }, assets: [] });

describe("a take that is measured", () => {
  it("has nothing wrong with it when it plays, is as long as its shot and fills the frame", async () => {
    assert.deepEqual(await flawsOf(await clip(PAN)), []);
    // Longer is fine, because the film ends it, and so is a frame less.
    assert.deepEqual(await flawsOf(await clip(PAN, { seconds: 3 }), { frames: 72 }), []);
    assert.deepEqual(await flawsOf(await clip(PAN), { seconds: 2.2 }), []);
  });

  it("is made again when it is too short, stutters or doesn't play", async () => {
    assert.deepEqual(await flawsOf(await clip(PAN), { seconds: 4 }), [{ what: "It is 2.0 seconds long, and the shot needs 4.0.", fix: "regenerate" }]);
    assert.deepEqual(await flawsOf(await clip(PAN, { rate: 12 }), { frames: 24, fps: 12 }), [{ what: "It has 12 frames a second and the film 24, so it stutters.", fix: "regenerate" }]);
    // Faster than the film is no stutter.
    assert.deepEqual(await flawsOf(await clip(PAN, { rate: 30 }), { frames: 60, fps: 30 }), []);
    const broken = join(folder, "broken.mp4");
    await writeFile(broken, (await readFile(await clip(PAN))).subarray(0, 9_000));
    const [first, ...others] = await flawsOf(broken);
    assert.deepEqual([first?.fix, others], ["regenerate", []]);
    assert.match(first?.what ?? "", /doesn't play/);
  });

  it("can be fixed here when it has black bars, and says where they are", async () => {
    assert.deepEqual(await flawsOf(await clip(`${PAN},drawbox=y=0:h=40:c=black:t=fill,drawbox=y=ih-40:h=40:c=black:t=fill`)), [{ what: "There are black bars at the top and the bottom.", fix: "postfx" }]);
    const [flaw, ...others] = await flawsOf(await clip(`${PAN},drawbox=x=0:w=60:c=black:t=fill:enable='between(n,20,34)'`));
    assert.deepEqual([flaw?.what, flaw?.fix, others], ["There is a black bar at the left side.", "postfx", []]);
    const [from = 0, to = 0] = flaw?.frames ?? [];
    assert(from >= 20 && from <= 27 && to >= 34 && to <= 41, `from ${from} to ${to}`);
  });

  it("is made again when it is black, or cut into several pictures", async () => {
    assert.deepEqual(await flawsOf(await clip(`${PAN},drawbox=c=black:t=fill`)), [{ what: "It is black from start to end.", fix: "regenerate" }]);
    const [gap, ...others] = await flawsOf(await clip(`${PAN},drawbox=c=black:t=fill:enable='between(n,18,30)'`));
    assert.deepEqual([gap?.what, gap?.fix, others], ["It goes black in the middle.", "regenerate", []]);
    // It may come up from black.
    assert.deepEqual(await flawsOf(await clip(`${PAN},drawbox=c=black:t=fill:enable='lt(n,5)'`)), []);
    const grid = `${PAN},drawbox=x=316:w=8:c=black:t=fill,drawbox=y=176:h=8:c=black:t=fill`;
    assert.deepEqual(await flawsOf(await clip(grid)), [{ what: "Black lines split it into several pictures.", fix: "regenerate" }]);
  });

  it("is made again when the camera should move and stands still, and only then", async () => {
    const [moving, still] = [await clip(PAN), await clip(STILL)];
    const staged = (video: string, move: Parameters<typeof spec>[0]) => ({ staging: { video, spec: spec(move) } });
    assert.deepEqual(await flawsOf(still, staged(moving, "dollyTrack")), [{ what: "The camera moves in the 3D staging, and here it stands still.", fix: "regenerate" }]);
    assert.deepEqual(await flawsOf(moving, staged(moving, "dollyTrack")), []);
    // Somebody walks in the staging, and its camera stands.
    assert.deepEqual(await flawsOf(still, staged(moving, "static")), []);
    // The staging only says that it moves.
    assert.deepEqual(await flawsOf(still, staged(still, "orbit")), []);
    // In the part of the scene that this shot is, it stands.
    const later = await clip(`${WIDE_MOVE},scale=640:360`);
    assert.deepEqual(await flawsOf(still, { staging: { video: later, spec: spec("pushIn"), part: { from: 0, to: 0.9 } } }), []);
    assert.equal((await flawsOf(still, { staging: { video: later, spec: spec("pushIn"), part: { from: 1, to: 2 } } })).length, 1);
  });
});

describe("a take that can't be measured", () => {
  it("has no flaw because a program took too long, and the job itself can still be stopped", async () => {
    const path = await clip(PAN);
    assert.deepEqual(await flawsOf(path, { timeoutMs: 1, seconds: 9 }), []);
    const over = new AbortController();
    over.abort();
    await assert.rejects(flawsOf(path, { signal: over.signal }), { name: "AbortError" });
  });

  it("keeps what else is known about it", async () => {
    const [path, still] = [await clip(PAN), await clip(STILL)];
    const gone = join(folder, "gone.mp4");
    assert.deepEqual(await flawsOf(path, { proxy: gone, seconds: 4 }), [{ what: "It is 2.0 seconds long, and the shot needs 4.0.", fix: "regenerate" }]);
    const staging = { video: gone, spec: spec("orbit") };
    assert.deepEqual(await flawsOf(still, { staging }), []);
    // A part that begins after the clip is over, or is a single frame, says nothing about a move.
    for (const part of [{ from: 10, to: 12 }, { from: 1, to: 1 }, { from: 1.5, to: 1 }]) assert.deepEqual(await flawsOf(still, { staging: { video: path, spec: spec("orbit"), part } }), []);
  });
});

/** It stands for a second, and then goes over the picture. */
const WIDE_MOVE = "crop=640:360:x='max(0,n-24)*20':y=200";

describe("what a machine heard in a take", () => {
  it("is the line when most of its words are there in their order, however they are written", () => {
    assert.equal(heardFlaw(["Is that my pot?"], "is that, my pot"), undefined);
    assert.equal(heardFlaw(["Karen, is that my pot? It’s boiling over."], "Karin is that my pod its boiling over"), undefined);
    assert.equal(heardFlaw([], "anything at all"), undefined);
    // One word that was misheard says nothing about a line of one word.
    assert.equal(heardFlaw(["Well."], "Whale"), undefined);
  });

  it("is a reason for another take when it is another line, or nobody says it", () => {
    assert.deepEqual(heardFlaw(["Is that my pot?"], "The weather is nice today"), { what: "It says “The weather is nice today”, and the line is “Is that my pot?”", fix: "regenerate" });
    assert.deepEqual(heardFlaw(["Well."], " "), { what: "Nobody says “Well.”", fix: "regenerate" });
  });

  it("is only compared with what the take was asked to say, and could", () => {
    const recipe: Recipe = { provider: "higgsfield", model: "m", prompt: "", params: {}, referenceAssetIds: [], lines: [{ beatId: "b", text: "Is that my pot?" }] };
    assert.deepEqual(linesAsked(recipe, false), ["Is that my pot?"]);
    assert.deepEqual(linesAsked(recipe, true), []);
    assert.deepEqual(linesAsked({ ...recipe, params: { generate_audio: false } }, false), []);
    assert.deepEqual(linesAsked({ ...recipe, params: { sound: "off" } }, false), []);
    const { lines: _, ...own } = recipe;
    assert.deepEqual(linesAsked(own, false), []);
  });
});
