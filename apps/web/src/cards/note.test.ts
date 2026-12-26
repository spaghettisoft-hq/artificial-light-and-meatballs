// @vitest-environment node
import { describe, expect, it } from "vitest";
import { type CardNote, EMPTY, type Heard, type Mark, sentencesOf, withHeard, withMark } from "./note";
import { timesOf } from "../memo/spoken";
import { shapeOf, thin } from "./stroke";
import type { Point } from "./note";

const phrase = (text: string, from: number, to: number, id = text): Heard => ({ id, text, from, to });
const drawn = (at: number, id = String(at)): Mark => ({ id, at, shape: "circle", box: { x: 0, y: 0, w: 0.1, h: 0.1 }, points: [] });
const note = (heard: Heard[], marks: Mark[]): CardNote => marks.reduce(withMark, heard.reduce(withHeard, EMPTY));
const said = (all: CardNote) => sentencesOf(all).map(({ text, marks }) => [text, ...marks]);

describe("a mark and what he says with it", () => {
  it("goes with the sentence he is in, also when he talks fast and draws twice", () => {
    const fast = phrase("This is a radio. It has to be a phone. And he sweats a little here.", 1000, 5000);
    expect(said(note([fast], [drawn(1300), drawn(4400)]))).toEqual([["This is a radio.", 1], ["It has to be a phone."], ["And he sweats a little here.", 2]]);
  });

  it("goes with the next one when he draws first, and with the last one when he draws after it", () => {
    const [one, two] = [phrase("Make it night.", 1000, 2000), phrase("And this is a phone.", 6000, 7500)];
    expect(said(note([one, two], [drawn(4500)]))).toEqual([["Make it night."], ["And this is a phone.", 1]]);
    // The next one is too far away to be about this.
    expect(said(note([one, two], [drawn(2400)]))).toEqual([["Make it night.", 1], ["And this is a phone."]]);
    expect(said(note([one], [drawn(2600)]))).toEqual([["Make it night.", 1]]);
  });

  it("can share a sentence, and can have none", () => {
    expect(said(note([phrase("Swap this and this.", 1000, 3000)], [drawn(1500), drawn(2500)]))).toEqual([["Swap this and this.", 1, 2]]);
    expect(said(note([phrase("Make it night.", 1000, 2000)], [drawn(9000)]))).toEqual([["Make it night."]]);
    expect(said(note([], [drawn(1)]))).toEqual([]);
  });

  it("keeps the order he drew in, and its number when words arrive late or twice", () => {
    const [first, second] = [phrase("This one goes.", 1000, 2000), phrase("This one stays.", 3000, 4000)];
    const marks = [drawn(1500), drawn(3500)];
    expect(said(note([second], marks))).toEqual([["This one stays.", 1, 2]]);
    expect(said(note([second, first, first], marks))).toEqual([["This one goes.", 1], ["This one stays.", 2]]);
    expect(said(note([first, second], [marks[1]!, marks[0]!, marks[1]!]))).toEqual([["This one goes.", 1], ["This one stays.", 2]]);
  });

  it("goes by when he said each part, when he paused in the middle of a thought", () => {
    // He says the first at once, is silent for five seconds, and says the rest in two parts.
    const text = "He is in the kitchen. This lamp has to be much brighter.";
    const whole: Heard = { ...phrase(text, 1000, 11_000), times: [[22, 1000, 2600], [42, 6500, 9000], [text.length, 9000, 11_000]] };
    expect(said(note([whole], [drawn(1500), drawn(8800)]))).toEqual([["He is in the kitchen.", 1], ["This lamp has to be much brighter.", 2]]);
    // In the pause he draws first and then says it.
    expect(said(note([whole], [drawn(4000)]))).toEqual([["He is in the kitchen."], ["This lamp has to be much brighter.", 1]]);
    // Without the times it would be a guess, and a wrong one.
    expect(said(note([phrase(text, 1000, 11_000)], [drawn(4000)]))).toEqual([["He is in the kitchen.", 1], ["This lamp has to be much brighter."]]);
  });

  it("stays with the sentence he paused in, however short the word behind the pause is", () => {
    const heardAs = (text: string, ...drafts: (string | undefined)[]) => {
      const pieces = drafts.map((each, index) => ({ from: index * 3000, to: index * 3000 + 3000, ...(each !== undefined && { text: each }) }));
      return { ...phrase(text, 0, drafts.length * 3000), times: timesOf(text, pieces) };
    };
    const lamp = "Make this lamp red. And move the chair.";
    // He draws as he goes on after the pause, or at the end of the pause.
    expect(said(note([heardAs(lamp, "Make this lamp", "Red.", "and move the chair")], [drawn(4000)]))).toEqual([["Make this lamp red.", 1], ["And move the chair."]]);
    expect(said(note([heardAs(lamp, "Make this lamp.", undefined)], [drawn(3200)]))).toEqual([["Make this lamp red.", 1], ["And move the chair."]]);
    expect(said(note([heardAs("No. Wait. This one.", "No", "Wait.", undefined)], [drawn(1000), drawn(4000), drawn(8000)]))).toEqual([["No.", 1], ["Wait.", 2], ["This one.", 3]]);
    // Words the draft had wrong before it don't move the next pause.
    expect(said(note([heardAs("It looks nothing like Elon Musk at all. Redo it.", "It looks nothing like a long mask at all.", "Redo it.")], [drawn(2800), drawn(3300)]))).toEqual([["It looks nothing like Elon Musk at all.", 1], ["Redo it.", 2]]);
  });

  it("splits his words where a sentence ends, and not in a number", () => {
    expect(said(note([phrase("Make it 3.5 seconds. Then “Over.” Really?!", 0, 100)], []))).toEqual([["Make it 3.5 seconds."], ["Then “Over.”"], ["Really?!"]]);
    expect(said(note([phrase("no stop at all", 0, 100)], []))).toEqual([["no stop at all"]]);
  });
});

/** A pen that shakes a little, always the same way. */
const shaky = (at: (t: number) => Point, steps = 60): Point[] => Array.from({ length: steps + 1 }, (_, index) => {
  const [x, y] = at(index / steps);
  return [x + Math.sin(index * 1.7) * 0.003, y + Math.cos(index * 2.3) * 0.004];
});
const round = (turns: number) => shaky((t) => [0.5 + 0.1 * Math.cos(t * turns * 2 * Math.PI), 0.6 + 0.2 * Math.sin(t * turns * 2 * Math.PI)]);
const WIDE = 16 / 9;

describe("what he drew", () => {
  it("is a circle when he goes around something, also when it stays open or overlaps", () => {
    for (const turns of [0.88, 1, 1.25]) {
      const { shape, box } = shapeOf(round(turns), WIDE);
      expect(shape).toBe("circle");
      expect([box.x, box.y, box.w, box.h].map((each) => Math.round(each * 10) / 10)).toEqual([0.4, 0.4, 0.2, 0.4]);
    }
  });

  it("is an arrow when he points, with or without a head, and it is about its tip", () => {
    const shaft = shaky((t) => [0.2 + 0.3 * t, 0.2 + 0.2 * t]);
    const head: Point[] = [[0.45, 0.4], [0.5, 0.4], [0.49, 0.31]];
    for (const points of [shaft, [...shaft, ...head]]) {
      const { shape, box } = shapeOf(points, WIDE);
      expect(shape).toBe("arrow");
      expect([box.x + box.w / 2, box.y + box.h / 2].map((each) => Math.round(each * 10) / 10)).toEqual([0.5, 0.4]);
    }
  });

  it("is a scribble when it is neither", () => {
    expect(shapeOf(shaky((t) => [0.2 + 0.4 * t, 0.5 + 0.1 * Math.sin(t * 40)], 200), WIDE).shape).toBe("scribble");
  });

  it("needs few points to look the same", () => {
    const all = Array.from({ length: 400 }, (_, index): Point => [0.5 + 0.1 * Math.cos(index / 60), 0.5 + 0.1 * Math.sin(index / 60)]);
    const few = thin(all);
    expect(few.length).toBeLessThan(40);
    expect(shapeOf(few, WIDE)).toMatchObject({ shape: "circle" });
    expect([few[0], few.at(-1)]).toEqual([[0.6, 0.5], all.at(-1)?.map((each) => Math.round(each * 1e4) / 1e4)]);
  });
});
