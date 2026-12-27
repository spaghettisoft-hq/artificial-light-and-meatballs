// Beats, cuts and tempo, on music that these tests make themselves. Nothing here is random, so a number that is off stays off.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { findBeats, snapCutsToBeats, SURE, tempoToLandOn } from "../audio/beat-sync.ts";
import { beatsIn, changeTempo } from "../audio/tempo.ts";
import { probe } from "../media/probe.ts";
import { toWav } from "../voice/sound.ts";
import { scratch } from "./helpers.ts";

const RATE = 24_000;
/** The same noise each time. */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) | 0;
    return state / 2 ** 31;
  };
}

type Song = { bpm: number; seconds?: number; from?: number; hats?: boolean; pad?: number; rate?: number };
/** A kick on each beat, a hat between two, and a chord under all of it. */
function song({ bpm, seconds = 20, from = 0, hats = true, pad = 0.1, rate = RATE }: Song): { samples: Float32Array; rate: number } {
  const [hiss, every] = [noise(7), 60 / bpm];
  const samples = Float32Array.from({ length: Math.round(seconds * rate) }, (_, index) => {
    const at = index / rate;
    const chord = pad * (Math.sin(2 * Math.PI * 220 * at) + Math.sin(2 * Math.PI * 277.2 * at));
    const air = hiss() * 0.01;
    if (at < from) return chord + air;
    const since = (at - from) % every;
    const kick = 0.7 * Math.sin(2 * Math.PI * 60 * since) * Math.exp(-18 * since);
    const between = (at - from + every / 2) % every;
    return chord + air + kick + (hats ? 0.12 * hiss() * Math.exp(-90 * between) : 0);
  });
  return { samples, rate };
}
const offBeat = (beats: readonly number[], { bpm, from = 0 }: Song): number =>
  Math.max(...beats.map((beat) => Math.abs(beat - from - Math.round(((beat - from) * bpm) / 60) * (60 / bpm))));

describe("the beat", () => {
  it("is found at any tempo that music has, down to a frame", () => {
    for (const bpm of [72, 90, 100, 120, 128, 140, 174]) {
      const found = findBeats(song({ bpm }));
      assert(Math.abs(found.bpm - bpm) < bpm * 0.005, `${found.bpm} for ${bpm}`);
      assert(offBeat(found.beatsSec, { bpm }) < 0.025, `${bpm}: ${offBeat(found.beatsSec, { bpm })} s off`);
      assert(Math.abs(found.beatsSec.length - (20 * bpm) / 60) <= 2, `${found.beatsSec.length} beats at ${bpm}`);
      assert(found.confidence > SURE, `${bpm}: ${found.confidence}`);
    }
  });

  it("starts where the music starts, and doesn't depend on how the file was made", () => {
    const late = { bpm: 110, from: 3.3 };
    const found = findBeats(song(late));
    assert(offBeat(found.beatsSec, late) < 0.025);
    assert(Math.abs((found.beatsSec[0] ?? 0) - 3.3) < 0.03, `The first one is at ${found.beatsSec[0]}.`);
    const quiet = song(late);
    quiet.samples = quiet.samples.map((value) => value * 0.05);
    assert.deepEqual(findBeats(quiet).beatsSec, found.beatsSec);
    const other = findBeats(song({ ...late, rate: 44_100 }));
    assert(Math.abs(other.bpm - found.bpm) < 0.3);
    assert.deepEqual(findBeats(song(late)), found, "The same music gives the same answer.");
  });

  it("isn't made up where there is none", () => {
    const hiss = noise(3);
    const sounds: Record<string, Float32Array> = {
      silence: new Float32Array(RATE * 10),
      "a note": Float32Array.from({ length: RATE * 10 }, (_, n) => 0.4 * Math.sin(n / 20)),
      noise: Float32Array.from({ length: RATE * 10 }, () => 0.3 * hiss()),
      nothing: new Float32Array(0),
      "one hit": Float32Array.from({ length: RATE * 10 }, (_, n) => (n > 50_000 && n < 52_000 ? 0.8 : 0)),
    };
    for (const [name, samples] of Object.entries(sounds)) {
      const { confidence } = findBeats({ samples, rate: RATE });
      assert(confidence < SURE, `${name}: ${confidence}`);
    }
  });
});

describe("cuts", () => {
  const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3];

  it("go to the nearest beat, and stay where none is near", () => {
    assert.deepEqual(snapCutsToBeats([0.45, 1.1, 2.2], beats), [0.5, 1, 2]);
    assert.deepEqual(snapCutsToBeats([0.45, 1.74, 9], beats, { mostSec: 0.1 }), [0.5, 1.74, 9]);
    assert.deepEqual(snapCutsToBeats([], beats), []);
    assert.deepEqual(snapCutsToBeats([0.4], []), [0.4]);
  });

  it("keep their order and some room, also when two want the same beat", () => {
    const cuts = [0.9, 1.1, 1.3];
    const out = snapCutsToBeats(cuts, beats, { apartSec: 0.2 });
    assert.equal(out.length, 3);
    for (const [index, cut] of out.entries()) assert(index === 0 || cut > (out[index - 1] ?? 0), out.join());
    const random = noise(11);
    for (let round = 0; round < 500; round++) {
      const some = Array.from({ length: 8 }, () => Math.abs(random()) * 10).sort((a, b) => a - b);
      const grid = Array.from({ length: 24 }, (_, n) => n * 0.43 + 0.1);
      const moved = snapCutsToBeats(some, grid);
      assert.equal(moved.length, some.length);
      moved.forEach((cut, index) => {
        assert(Math.abs(cut - (some[index] ?? 0)) <= 0.25 + 1e-9);
        assert(index === 0 || cut >= (moved[index - 1] ?? 0), `${some.join()} became ${moved.join()}`);
      });
    }
  });
});

describe("a gentle change of tempo", () => {
  it("puts a beat on the moment, or says that it can't", () => {
    assert.equal(tempoToLandOn(10, [9, 9.75, 10.375, 11]), 0.975);
    assert.equal(tempoToLandOn(10, [10]), 1);
    assert.equal(tempoToLandOn(10, [9, 11]), undefined);
    assert.equal(tempoToLandOn(0, [0, 1]), undefined);
    // Rounding never makes it more than the server takes.
    assert.equal(tempoToLandOn(1, [1.04 + 5e-10]), 1.04);
    assert.equal(tempoToLandOn(1, [0.96 - 5e-10]), 0.96);
    for (let moment = 0.1; moment < 60; moment += 0.37) {
      for (const edge of [0.96, 1.04]) {
        const tempo = tempoToLandOn(moment, [moment * edge]);
        assert(tempo !== undefined && tempo >= 0.96 && tempo <= 1.04, `${moment} at ${edge}: ${tempo}`);
      }
    }
  });

  it("moves every beat by as much, at the same pitch", async () => {
    const folder = await scratch();
    const [from, to] = [join(folder, "song.wav"), join(folder, "faster.wav")];
    await writeFile(from, toWav(song({ bpm: 120, pad: 0.2 })));
    await changeTempo(from, to, 1.04);
    assert(Math.abs(((await probe(to)).durationMs ?? 0) - 20_000 / 1.04) < 60);
    const [before, after] = [await beatsIn(from), await beatsIn(to)];
    assert(Math.abs(before.bpm - 120) < 0.6 && Math.abs(after.bpm - 124.8) < 0.8, `${before.bpm} became ${after.bpm}`);
    for (const tempo of [0.95, 1.05, 2, Number.NaN]) await assert.rejects(changeTempo(from, to, tempo), RangeError);
  });
});
