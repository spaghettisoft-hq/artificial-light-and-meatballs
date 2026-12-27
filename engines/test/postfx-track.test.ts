import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lostIn, MATTE } from "../postfx/track/artifacts.ts";
import { back, fitted, moved, type Point, toCorners } from "../postfx/track/homography.ts";
import { addTracker, OWN_TRACKER, track } from "../postfx/track/track.ts";
import { drifting, farthest, signFilm, type SignFilm } from "./moving-sign.ts";

const SIZE = { width: 480, height: 270 };
const UNIT: Point[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
const followed = (film: SignFilm, pinned: number[], place = film.place) =>
  track({ width: film.width, height: film.height, frames: film.frames, first: 100, tracker: OWN_TRACKER, pins: pinned.map((frame) => ({ frame: 100 + frame, corners: place(frame).map(([x, y]) => [x, y]) })) }, signFilm(film));

describe("something flat that is followed", () => {
  it("goes there and back by the same way", () => {
    const corners: Point[] = [[0.2, 0.3], [0.7, 0.25], [0.8, 0.9], [0.1, 0.7]];
    const there = toCorners(corners);
    const home = there && back(there);
    assert(there && home);
    for (const [at, corner] of UNIT.entries()) assert(Math.hypot(...moved(there, corner).map((one, axis) => one - (corners[at]?.[axis] ?? 0))) < 1e-9);
    for (const point of [[0.4, 0.4], [0.9, 0.1]] satisfies Point[]) assert(Math.hypot(...moved(home, moved(there, point)).map((one, axis) => one - (point[axis] ?? 0))) < 1e-9);
    assert.equal(fitted(UNIT.map(([x]) => ({ from: [x, x], to: [x, x] }))), undefined, "All on one line is no flat thing.");
  });

  it("is where it is, from one pin and to less than a pixel", async () => {
    const film = { ...SIZE, frames: 40, place: drifting, light: (frame: number) => 1 - frame * 0.01 };
    const started = performance.now();
    const { frames, tracker } = await followed(film, [12]);
    console.log(`followed 40 frames in ${Math.round(performance.now() - started)} ms`);
    assert.deepEqual([tracker, frames.length, frames[0]?.frame], [OWN_TRACKER, 40, 100]);
    for (const [frame, { homography, confidence, light }] of frames.entries()) {
      assert(confidence > 0.8, `frame ${frame}: ${confidence}`);
      const off = farthest(UNIT.map((corner) => moved(homography, corner)), drifting(frame), SIZE);
      assert(off < 1.2, `frame ${frame} is ${off.toFixed(2)} pixels off`);
      const wanted = (1 - frame * 0.01) / (1 - 0.12);
      const middle = light[40] ?? 0;
      assert(Math.abs(middle - wanted) < 0.06, `the light in frame ${frame} is ${middle.toFixed(2)} and not ${wanted.toFixed(2)}`);
    }
    assert.deepEqual(lostIn(frames, 0.6), []);
  });

  it("says in which frames something covers it, and finds it again after that", async () => {
    // A hand as large as the sign goes over it, from frame 14 to 21.
    const hand = (frame: number) => (frame >= 14 && frame <= 21 ? { x: 0.1, y: 0.15, w: 0.7, h: 0.7 } : undefined);
    const { frames } = await followed({ ...SIZE, frames: 36, place: drifting, hand }, [4]);
    assert.deepEqual(lostIn(frames, 0.6), [114, 115, 116, 117, 118, 119, 120, 121]);
    const last = frames.at(-1);
    assert(last && farthest(UNIT.map((corner) => moved(last.homography, corner)), drifting(35), SIZE) < 1.5);
  });

  it("stays on it behind a hand that covers a part, and knows which part", async () => {
    const hand = (frame: number) => (frame >= 6 && frame <= 20 ? { x: 0.28 + frame * 0.01, y: 0, w: 0.07, h: 1 } : undefined);
    const { frames } = await followed({ ...SIZE, frames: 24, place: drifting, hand }, [0]);
    assert.deepEqual(lostIn(frames, 0.6), []);
    const at = 12;
    const one = frames[at];
    assert(one);
    assert(farthest(UNIT.map((corner) => moved(one.homography, corner)), drifting(at), SIZE) < 1.5);
    const matte = Buffer.from(one.matte, "base64");
    const { x, w } = hand(at) ?? { x: 0, w: 0 };
    const [right, wrong] = [{ count: 0 }, { count: 0 }];
    for (let index = 0; index < MATTE * MATTE; index++) {
      const [px] = moved(one.homography, [((index % MATTE) + 0.5) / MATTE, (Math.floor(index / MATTE) + 0.5) / MATTE]);
      const isBehind = px > x + 0.01 && px < x + w - 0.01;
      const isClear = px < x - 0.03 || px > x + w + 0.03;
      if (!isBehind && !isClear) continue;
      ((matte[index] ?? 0) > 127 === isClear ? right : wrong).count++;
    }
    assert(wrong.count < (right.count + wrong.count) * 0.02, `${wrong.count} of ${right.count + wrong.count} are wrong`);
  });

  it("is never sure of something without anything on it, or that isn't flat any more", async () => {
    const plain = { ...SIZE, frames: 8, place: drifting, light: () => 0, grain: 0.2 };
    assert.deepEqual(lostIn((await followed(plain, [0])).frames, 0.6), [101, 102, 103, 104, 105, 106, 107]);
    // The pin is on the wall, and says that it moves like the sign.
    const wrong = await followed({ ...SIZE, frames: 30, place: drifting }, [0, 29], (frame) => (frame === 0 ? drifting(0) : [[0.05, 0.05], [0.2, 0.05], [0.2, 0.2], [0.05, 0.2]]));
    assert(lostIn(wrong.frames, 0.6).length > 5, "Two pins that can't both be right.");
  });

  it("goes by two pins, and by nobody who isn't free to use", async () => {
    const { frames } = await followed({ ...SIZE, frames: 30, place: drifting }, [3, 25]);
    for (const [frame, { homography }] of frames.entries()) assert(farthest(UNIT.map((corner) => moved(homography, corner)), drifting(frame), SIZE) < 1.2, `frame ${frame}`);
    const follow = () => [];
    assert.throws(() => addTracker({ id: "cotracker3", licenses: ["Apache-2.0", "CC-BY-NC-4.0"], follow }), /CC-BY-NC-4\.0/);
    assert.throws(() => addTracker({ id: "nobody", licenses: [], follow }), /no license/);
    addTracker({ id: "sam-2.1", licenses: ["Apache-2.0"], follow });
    assert.deepEqual(await track({ ...SIZE, frames: 1, first: 0, tracker: "sam-2.1", pins: [] }, new Uint8Array(SIZE.width * SIZE.height * 3)), { version: 1, tracker: "sam-2.1", frames: [] });
  });
});
