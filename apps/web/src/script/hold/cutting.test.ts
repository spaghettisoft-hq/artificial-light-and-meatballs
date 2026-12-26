// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Scissors } from "./cutting";
import { layTable } from "./table";
import type { Piece, VersionRow } from "./version";

const table = layTable({ left: 60, top: 54, right: 1440, bottom: 900 }, [50, 40], 3);
const other = layTable({ left: 0, top: 54, right: 390, bottom: 780 }, [20, 50], 3);
const row = (key: string, at: number, kind: VersionRow["kind"] = "line"): VersionRow => ({ key, group: 0, row: at, length: 40, kind, from: undefined });
const ROWS = [row("p1", 0, "title"), row("a/0", 1), row("a/1", 2), row("b/0", 3), row("p2", 5, "title"), row("c/0", 6)];
const piece = (id: string, ...rows: string[]): Piece => ({ id, title: 8, rows, again: false });
const again = (...pieces: Piece[]): Piece[] => pieces.map((one) => ({ ...one, again: true }));
const [A, B, C] = [piece("a", "a/0", "a/1"), piece("b", "b/0"), piece("c", "c/0")];
/** Nothing is cut before the column is at the side. */
const ASIDE = 800;
const DONE = 1_100;

function scissors(pieces: readonly Piece[] = [], { isCalm = false, isNew = true } = {}) {
  const made = new Scissors(isCalm);
  const show = (now: number, next: readonly Piece[], on = table) => made.show(now, { table: on, shape: 16 / 9, rows: ROWS, pieces: next, isNew: true });
  made.show(0, { table, shape: 16 / 9, rows: ROWS, pieces, isNew });
  return { made, show };
}
const isIn = (made: Scissors, key: string, now: number, index: number): boolean => {
  const frame = made.sheet(now).find((one) => one.index === index)?.frame;
  const [x, y, length] = made.at(key, now);
  return frame !== undefined && x >= frame.x && x + length <= frame.x + frame.wide && y > frame.y && y < frame.y + frame.high;
};

describe("a script that is cut into scenes", () => {
  it("is read once from top to bottom before there is a scene, and then nothing moves", () => {
    const { made } = scissors();
    const ys = [2_000, 8_000, 15_000].map((now) => made.light(now)?.y ?? 0);
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
    expect(new Set(ys).size).toBe(3);
    // It has no end to reach too early, and it passes only once.
    expect([made.isReading(45_000), (made.light(45_000)?.y ?? 0) > (made.light(30_000)?.y ?? 0)]).toEqual([true, true]);
    expect([made.isMoving(70_000), made.isReading(70_000)]).toEqual([false, false]);
  });

  it("cuts right under the last row of a scene, and puts its rows into a frame", () => {
    const { made, show } = scissors();
    show(5_000, [A]);
    const [cut] = made.lines(5_300);
    expect(cut?.at[1]).toBeGreaterThan(made.at("a/1", 5_000)[1]);
    expect(cut?.at[1]).toBeLessThan(made.at("b/0", 5_000)[1]);
    expect(made.sheet(5_300)).toEqual([]);
    expect(["a/0", "a/1", "b/0"].map((key) => isIn(made, key, 5_000 + DONE, 0))).toEqual([true, true, false]);
    // The title of the part goes with its first scene, and the next part keeps its own.
    expect([made.brightness("p1", 5_000 + DONE), made.brightness("p2", 5_000 + DONE)]).toEqual([0, 1]);
  });

  it("makes one cut after the other when several come at once", () => {
    const { made, show } = scissors();
    show(5_000, [A, B, C]);
    expect([5_600, 6_200, 6_900].map((now) => made.sheet(now).length)).toEqual([1, 2, 3]);
    // And the light goes out with the last one.
    expect(made.light(8_000)?.alpha).toBe(0);
  });

  it("waits with the first cut until the column is at the side", () => {
    const { made, show } = scissors();
    show(100, [A]);
    expect(made.lines(ASIDE - 10)).toEqual([]);
    expect(made.lines(ASIDE + 200)).toHaveLength(1);
  });

  it("only moves what changes when the cut is mended, without cutting again", () => {
    const { made, show } = scissors();
    show(5_000, [A, B]);
    show(9_000, [A, piece("b,c", "b/0", "c/0")]);
    const before = made.at("a/0", 9_000);
    expect(made.lines(9_200)).toEqual([]);
    expect(made.at("a/0", 9_250)).toEqual(before);
    expect(["b/0", "c/0"].map((key) => isIn(made, key, 9_000 + DONE, 1))).toEqual([true, true]);
    // Starting over, all of it goes back where it was.
    show(12_000, []);
    expect(made.at("a/0", 13_500)[0]).toBeCloseTo(table.script(1, 7, 40)[0]);
  });

  it("goes over all of them once more when the check found something, and stands at the next one", () => {
    const { made, show } = scissors();
    show(5_000, [A, B, C]);
    show(10_000, again(A, B, C));
    const lit = (now: number) => ["a/0", "b/0", "c/0"].map((key) => made.inLight(key, now).light).map((light, _, all) => light > 0.1 && light === Math.max(...all));
    expect(made.sheet(11_000).map(({ bright }) => bright)).toEqual([0.5, 0.5, 0.5]);
    expect([12_000, 17_000, 25_900].map(lit)).toEqual([[true, false, false], [false, true, false], [false, false, true]]);
    show(26_000, [A, ...again(B, C)]);
    expect(lit(26_500)).toEqual([false, true, false]);
    expect(made.sheet(26_500).map(({ bright }) => bright)).toEqual([1, 0.5, 0.5]);
    // One that is split now has its frames at once, and no title comes back to the column.
    show(27_000, [A, B, C]);
    expect(made.inLight("c/0", 27_500)).toEqual({ bright: 1, light: 0 });
    show(28_000, [piece("a1", "a/0"), piece("a2", "a/1"), B, C]);
    expect([made.sheet(28_600).length, made.brightness("p1", 28_001), made.lines(28_300).length]).toEqual([4, 0, 0]);
  });

  it("goes over them for somebody who came back in between, too", () => {
    const { made, show } = scissors([A, B, C], { isNew: false });
    show(5_000, again(A, B, C));
    expect([made.isReading(12_000), made.isMoving(12_000)]).toEqual([true, false]);
    expect(made.inLight("b/0", 13_000).light).toBeGreaterThan(0.9);
    expect(made.isReading(70_000)).toBe(false);
  });

  it("stands as it is for somebody who comes back, who wants less motion, or who turns the phone", () => {
    for (const { made } of [scissors([A], { isNew: false }), scissors([A], { isCalm: true })]) {
      expect(isIn(made, "a/0", 1, 0)).toBe(true);
      expect([made.isMoving(1), made.lines(1), made.light(1)]).toEqual([false, [], undefined]);
    }
    const { made, show } = scissors();
    show(5_000, [A]);
    show(9_000, [A], other);
    expect(isIn(made, "a/0", 9_001, 0)).toBe(true);
  });

  it("has room for all of them, in the film's own shape", () => {
    for (const [on, shape] of [[table, 16 / 9], [table, 9 / 16], [other, 16 / 9], [other, 1]] as const) for (const count of [1, 7, 22, 60]) {
      const frames = on.sheet(count, shape);
      expect(frames).toHaveLength(count);
      expect(Math.max(...frames.map(({ x, wide }) => x + wide))).toBeLessThanOrEqual(on === table ? 1_400 : 380);
      expect(Math.max(...frames.map(({ y, high }) => y + high))).toBeLessThanOrEqual(on === table ? 830 : 700);
      expect((frames[0]?.wide ?? 0) / (frames[0]?.high ?? 1)).toBeCloseTo(shape);
    }
  });
});
