// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { BeatSpan, Film } from "../../film";
import { Playhead } from "./playhead";
import { fitOf, Retimer } from "./retimer";
import { Snapper } from "./snap";
import { StripView } from "./view";

const FRAME = 1 / 60;

function viewAt(scale: number): StripView {
  const view = new StripView();
  view.resize(1000, 2000);
  view.zoomTo(scale, 0);
  view.jump();
  return view;
}

describe("the playhead", () => {
  it("is where the picture is at once, and is drawn there a moment later", () => {
    const playhead = new Playhead(viewAt(2));
    playhead.jump(300);
    expect(playhead.frame).toBe(300);
    const drawn: number[] = [];
    for (let i = 0; i < 40; i++) {
      drawn.push(playhead.x);
      playhead.tick(FRAME);
    }
    expect(drawn[0]).toBeLessThan(100);
    expect(drawn.every((x, i) => i === 0 || x >= (drawn[i - 1] ?? 0))).toBe(true);
    expect(playhead.moving).toBe(false);
  });

  it("leaves the hand at the hand's speed and stops exactly on a mark", () => {
    const view = viewAt(2);
    const playhead = new Playhead(view);
    playhead.place(500);
    playhead.flick(900, 1999, [612], new Snapper(), false);
    const before = playhead.frame;
    playhead.tick(0.004);
    expect(((playhead.frame - before) * view.scale) / 0.004).toBeGreaterThan(850);
    for (let i = 0; i < 200; i++) playhead.tick(FRAME);
    expect(playhead.frame).toBe(612);
  });

  it("gives less and less past the end, and never lets go", () => {
    const playhead = new Playhead(viewAt(2));
    const pulls = [-20, -100, -400, -4000].map((frame) => -playhead.rubber(frame, 1999) * 2);
    expect(pulls.every((pull, i) => pull > (pulls[i - 1] ?? 0) && pull < 90)).toBe(true);
    expect(playhead.rubber(40, 1999)).toBe(40);
  });
});

describe("retiming", () => {
  const beat: BeatSpan = { id: "b", sceneId: "s", at: 100, frames: 20, gap: 0, overrun: 12, line: "Hi" };
  const film = { fps: 24 } as Film;

  it("does nothing until the hand means it", () => {
    const view = viewAt(1);
    const drag = new Retimer(view, film, { kind: "gap", beat }, 50);
    expect(drag.move(2, false)).toBeUndefined();
    drag.finish(50);
    expect([drag.changed, view.moving]).toEqual([false, false]);
  });

  it("puts the edge between whole frames, under the hand", () => {
    const view = viewAt(4);
    const drag = new Retimer(view, film, { kind: "gap", beat }, 50);
    drag.move(4, true);
    drag.move(34, true);
    drag.tick(FRAME, drag.value, beat.at);
    const edge = view.toX(100) + drag.value * view.scale;
    expect(edge - view.toX(99.999)).toBeCloseTo(38, 0);
    expect(drag.value).toBe(Math.round(38 / 4));
  });

  it("catches where the voice fits, and a click makes room for a breath as well", () => {
    const drag = new Retimer(viewAt(4), film, { kind: "length", beat }, 50);
    drag.move(4, false);
    drag.move(41, false);
    expect([drag.value, drag.snapped]).toEqual([32, true]);
    expect(fitOf(beat)).toBe(40);
  });

  it("never makes a pause shorter than none", () => {
    const drag = new Retimer(viewAt(4), film, { kind: "gap", beat }, 50);
    drag.move(-80, false);
    expect(drag.value).toBe(0);
  });
});
