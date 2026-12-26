// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Film } from "../film";
import { duckLevel, placedSounds, planVoices } from "./audio/plan";
import { runsOf, showsFrom } from "./picture/shows";
import { gapMarks, Snapper } from "./strip/snap";
import { StripView } from "./strip/view";
import { passEnd, planPass, positionAt } from "./transport";

const video = (assetId: string, from: number) => ({ type: "video", assetId, in: from, fit: "cover" }) as const;
const flat = { gainDb: 0, fadeIn: 0, fadeOut: 0, speech: true, trackId: "t" };
const film: Film = {
  id: "film",
  fps: 24,
  width: 1920,
  height: 1080,
  frames: 96,
  segments: [
    { id: "a", at: 0, frames: 24, picture: video("one", 0) },
    { id: "b", at: 24, frames: 24, picture: video("one", 24) },
    { id: "c", at: 48, frames: 48, picture: video("two", 10) },
  ],
  overlays: [],
  sounds: [
    { id: "a", at: 0, frames: 24, assetId: "one", in: 0, ...flat },
    { id: "b", at: 24, frames: 24, assetId: "one", in: 24, ...flat },
  ],
  tracks: [],
  scores: [],
  activeScoreId: null,
  duckDb: -20,
  ducks: [{ at: 24, frames: 24 }],
  captions: [],
  cues: [{ at: 47, beatId: "x" }],
  scenes: [],
  beats: [],
  shots: [],
  media: {},
};
const whole = { range: { at: 0, frames: 96 }, looping: false, waitForCues: true };

describe("transport", () => {
  it("stops after the frame that waits for a click, then goes on to the end", () => {
    const first = planPass(film, 0, 10, 1, whole);
    expect([first.to, first.then]).toEqual([48, "wait"]);
    expect(passEnd(first)).toBe(12);
    expect(planPass(film, 48, 10, 1, whole)).toMatchObject({ to: 96, then: "end" });
  });

  it("never runs past either end, in either direction", () => {
    const back = planPass(film, 48, 0, -2, whole);
    expect(positionAt(back, 0.5)).toBe(24);
    expect(positionAt(back, 99)).toBe(0);
  });
});

describe("pictures", () => {
  it("treats uncut footage as one run, so nothing swaps in the middle of it", () => {
    expect(runsOf(film).map(({ at, frames }) => [at, frames])).toEqual([[0, 48], [48, 48]]);
  });

  it("looks past the end of a loop to its start", () => {
    const lap = planPass(film, 40, 0, 1, { ...whole, looping: true, waitForCues: false });
    const next = planPass(film, 0, passEnd(lap), 1, { ...whole, looping: true, waitForCues: false });
    const shows = showsFrom(runsOf(film), [lap, next], 60, 3);
    expect(shows.map(({ run }) => run.at)).toEqual([48, 0, 48]);
  });
});

describe("sound", () => {
  it("joins neighbours cut from one recording, and places them on the clock", () => {
    const sounds = placedSounds(film);
    expect(sounds).toHaveLength(1);
    const pass = planPass(film, 12, 100, 1, { ...whole, waitForCues: false });
    const [voice] = planVoices(sounds, [pass], 100, 200, (id) => id);
    expect(voice).toMatchObject({ when: 100, offset: 0.5, until: 101.5 });
  });

  it("runs every track of an imported film across a scene boundary without a seam", () => {
    const track = (assetId: string, at: number, from: number, gainDb = 0) =>
      ({ id: `${assetId}/${at}`, at, frames: 24, assetId, in: from, ...flat, gainDb });
    // The picture's own sound, an effect and the music, cut into two scenes at frame 24.
    const sounds = [
      track("film", 0, 40), track("door", 0, 5, -6), track("music", 0, 40),
      track("film", 24, 64), track("door", 24, 29, -6), track("music", 24, 64),
    ];
    expect(placedSounds({ ...film, sounds }).map(({ assetId, at, frames }) => [assetId, at, frames])).toEqual([
      ["film", 0, 48], ["door", 0, 48], ["music", 0, 48],
    ]);
  });

  it("keeps a real cut a cut", () => {
    const at = (start: number, from: number, more: object = {}) =>
      ({ id: `${start}`, at: start, frames: 24, assetId: "film", in: from, ...flat, ...more });
    for (const next of [at(24, 65), at(25, 64), at(24, 64, { gainDb: -3 }), at(24, 64, { fadeIn: 4 })]) {
      expect(placedSounds({ ...film, sounds: [at(0, 40), next] })).toHaveLength(2);
    }
  });

  it("brings the music down before the first word and back after the last", () => {
    expect(duckLevel(film, 10)).toBe(1);
    expect(duckLevel(film, 24)).toBeCloseTo(0.1);
    expect(duckLevel(film, 47)).toBeCloseTo(0.1);
    expect(duckLevel(film, 60)).toBe(1);
  });
});

describe("the strip", () => {
  it("keeps the frame under the pointer still while it zooms", () => {
    const view = new StripView();
    view.resize(1000, 2000);
    const frame = view.toFrame(400);
    view.zoomBy(6, 400);
    for (let step = 0; step < 90; step++) {
      view.tick(1 / 60);
      expect(view.toX(frame)).toBeCloseTo(400, 0);
    }
    expect(view.moving).toBe(false);
  });

  it("holds a mark a little longer than it takes to find it", () => {
    const snap = new Snapper();
    expect(snap.snap(109, [100], 1)).toBe(109);
    expect(snap.snap(106, [100], 1)).toBe(100);
    expect(snap.snap(110, [100], 1)).toBe(100);
    expect(snap.snap(114, [100], 1)).toBe(114);
  });

  it("offers pauses in quarters of a second", () => {
    expect(gapMarks(24).slice(0, 5)).toEqual([0, 6, 12, 18, 24]);
  });
});
