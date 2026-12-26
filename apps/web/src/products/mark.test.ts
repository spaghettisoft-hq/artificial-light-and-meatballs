// @vitest-environment node
import { expect, it } from "vitest";
import { shapeIn } from "./Mark";

const SIZE = 64;
/** Pixels from a drawing: what is at each spot, from -1 to 1 both ways, as [light, alpha]. */
function draw(at: (x: number, y: number) => [light: number, alpha: number]): number[] {
  return Array.from({ length: SIZE * SIZE }, (_, index) => {
    const [light, alpha] = at(((index % SIZE) + 0.5) / 32 - 1, (Math.floor(index / SIZE) + 0.5) / 32 - 1);
    return [light, light, light, alpha];
  }).flat();
}
/** A square with round corners, as app icons have. */
const isInIcon = (x: number, y: number, half: number) => Math.abs(x / half) ** 5 + Math.abs(y / half) ** 5 <= 1;
const kindOf = (pixels: number[]) => shapeIn(pixels, SIZE).kind;
const scaleOf = (pixels: number[]) => {
  const shape = shapeIn(pixels, SIZE);
  return shape.kind === "none" ? 0 : Number(/scale\(([\d.]+)\)/.exec(shape.fit)?.[1]);
};

it("knows an app icon by its sides, and fills the tile with it, margin and shadow or not", () => {
  expect(kindOf(draw(() => [40, 255]))).toBe("full");
  expect(kindOf(draw((x, y) => [200, isInIcon(x, y, 1) ? 255 : 0]))).toBe("full");
  // One for the Mac takes four fifths of its file, with a soft shadow under it.
  const mac = draw((x, y) => (isInIcon(x, y, 0.8) ? [30, 255] : [0, isInIcon(x, y - 0.05, 0.9) ? 60 : 0]));
  expect(kindOf(mac)).toBe("full");
  expect(scaleOf(mac)).toBeCloseTo(1.25, 1);
});

it("gives a bare shape a ground it can be seen on, at one size whatever the margin", () => {
  const circle = (half: number, light: number) => draw((x, y) => [light, Math.hypot(x, y) <= half ? 255 : 0]);
  expect(kindOf(circle(1, 20))).toBe("dark");
  expect(kindOf(circle(1, 250))).toBe("light");
  expect(scaleOf(circle(0.5, 20))).toBeCloseTo(2 * scaleOf(circle(1, 20)), 1);
});

it("leaves a long wordmark and an empty file to the letters", () => {
  expect(kindOf(draw((_, y) => [0, Math.abs(y) < 0.2 ? 255 : 0]))).toBe("none");
  expect(kindOf(draw(() => [0, 0]))).toBe("none");
});
