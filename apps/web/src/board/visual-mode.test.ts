// @vitest-environment node
import { expect, it } from "vitest";
import { visualFor, visualModeIn } from "./visual-mode";

it("shows the drawing, until there is something that draws the mode he asked for", () => {
  const today = { keyframe: "drawing" };
  expect([visualModeIn(today), visualModeIn(today, "previs-3d")]).toEqual(["keyframe", "keyframe"]);
  expect(visualFor(today, "previs-3d")).toBe("drawing");
  const later = { ...today, "previs-3d": "space" };
  expect([visualFor(later), visualFor(later, "previs-3d")]).toEqual(["drawing", "space"]);
});
