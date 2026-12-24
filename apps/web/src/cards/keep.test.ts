import { afterEach, expect, it } from "vitest";
import { clearNote, draw, hear, noteOn } from "./keep";
import type { Mark } from "./note";

const mark = (id: string, points = 2): Mark => ({ id, at: Number(id), shape: "scribble", box: { x: 0, y: 0, w: 0.1, h: 0.1 }, points: Array.from({ length: points }, () => [0, 0]) });
const on = (sceneId: string) => noteOn(sceneId).marks.map(({ id, points }) => `${id}:${points.length}`);
afterEach(() => localStorage.clear());

it("starts over on another picture, with or without a take, and keeps his words", () => {
  hear("s", { id: "a", text: "Make it night.", from: 0, to: 1 });
  draw("s", mark("1"), "take-1");
  draw("s", mark("2"), "take-1");
  expect(on("s")).toEqual(["1:2", "2:2"]);
  // The same line, longer with each move of his hand.
  for (const points of [2, 3, 4]) draw("s", mark("3", points));
  draw("s", mark("4"));
  expect(on("s")).toEqual(["3:4", "4:2"]);
  draw("s", mark("5"), "take-2");
  expect(on("s")).toEqual(["5:2"]);
  expect(noteOn("s").heard.map(({ text }) => text)).toEqual(["Make it night."]);
  expect(on("other")).toEqual([]);
  clearNote("s");
  expect(noteOn("s")).toEqual({ heard: [], marks: [] });
});

it("starts empty when what is kept can't be read", () => {
  for (const text of ["", "{", '{"heard":1}']) {
    localStorage.setItem("alm.card.broken", text);
    expect(noteOn("broken")).toEqual({ heard: [], marks: [] });
  }
});
