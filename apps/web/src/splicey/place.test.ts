import { expect, it } from "vitest";
import { standAt } from "./place";

const window = { w: 1440, h: 900 };
const own = { w: 480, h: 250 };

it("stands down on the right, and steps aside for what is circled there", () => {
  expect(standAt([], own, window)).toBe("bottom-right");
  expect(standAt([{ x: 200, y: 200, w: 300, h: 100 }], own, window)).toBe("bottom-right");
  expect(standAt([{ x: 1100, y: 700, w: 100, h: 60 }], own, window)).toBe("bottom-left");
  expect(standAt([{ x: 100, y: 700, w: 1200, h: 60 }], own, window)).toBe("top-right");
});

it("stands on the film along the bottom, so that all of it can be circled", () => {
  const section = { x: 1000, y: 800, w: 200, h: 70 };
  expect(standAt([section], own, window)).toBe("bottom-left");
  expect(standAt([section], own, window, 127)).toBe("bottom-right");
});

it("covers the least when the director circles nearly everything", () => {
  expect(standAt([{ x: 0, y: 0, w: 1440, h: 780 }], own, window)).toBe("bottom-right");
});

it("moves only when it uncovers a lot, and stays where he covers nothing", () => {
  const right = { x: 1000, y: 500, w: 300, h: 300 };
  expect(standAt([right], own, window, 0, "bottom-right")).toBe("bottom-left");
  // Home is free again, and he has no reason to go.
  expect(standAt([], own, window, 0, "bottom-left")).toBe("bottom-left");
  const everywhere = { x: 0, y: 0, w: 1440, h: 890 };
  expect(standAt([everywhere], own, window, 0, "bottom-left")).toBe("bottom-left");
});

it("moves when he has grown over what he talks about", () => {
  const lines = { x: 1000, y: 300, w: 400, h: 200 };
  expect(standAt([lines], { w: 480, h: 250 }, window, 0, "bottom-right")).toBe("bottom-right");
  expect(standAt([lines], { w: 480, h: 450 }, window, 0, "bottom-right")).toBe("bottom-left");
});
