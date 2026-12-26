// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Hold, Line, Seat } from "./model";
import { lettersIn, rowsOf, shownOf, WIDEST, wrap } from "./rows";
import { layTable } from "./table";
import { madeSoFar } from "./version";

const long = "There are two spoons in this kitchen, and one of them is only for people who knock before they come in.";
const lines: Line[] = [
  { id: "1", speaker: "Nonna", text: "Who puts a kettle on for soup?" },
  { id: "2", speaker: "Neighbor", text: long },
  { id: "3", text: "", action: "To the kettle." },
];
const seat = (id: string, more: Partial<Seat> = {}): Seat => ({ id, vendor: "openai", state: "done", lines, ...more });

describe("a take as a page", () => {
  it("has a row for every row of its words, as long as they are", () => {
    const rows = rowsOf(lines);
    expect(rows.map(({ row }) => row)).toEqual([0, 1, 2, 3]);
    expect(rows.map(({ length }) => length)).toEqual([30, ...wrap(long).map((text) => text.length), 14]);
    for (const { length } of rows) expect(length).toBeLessThanOrEqual(WIDEST);
    expect(rows.map(({ isQuiet }) => isQuiet)).toEqual([false, false, false, true]);
  });

  it("shows as many letters as there are by now, in the same order as the words beside it", () => {
    expect(lettersIn(lines)).toBe(30 + long.length + 14);
    expect(shownOf(lines, 33).map(({ words }) => words)).toEqual(["Who puts a kettle on for soup?", "The"]);
    expect(shownOf(lines, 0)).toEqual([]);
    expect(rowsOf(lines).filter(({ from }) => from < 33)).toHaveLength(2);
  });

  it("leaves a gap before each part", () => {
    const parts = [{ id: "1", text: "One.", part: "a" }, { id: "2", text: "Two.", part: "b" }];
    expect(rowsOf(parts).map(({ row }) => row)).toEqual([0, 2]);
  });
});

describe("where the one version comes from", () => {
  const hold = (version: Line[], seats = [seat("gpt")]): Hold => ({ run: "r", state: "going", seats, editor: { words: "", version: { isDone: false, scenes: [], parts: [{ id: "a", name: "Soup" }], lines: version.map((line) => ({ ...line, part: "a" })) } } });
  const from = (line: Partial<Line>, idea = "", seats?: Seat[]) => madeSoFar(hold([{ id: "x", text: "", ...line }], seats), idea).slice(1).map((row) => (typeof row.from === "object" ? `${row.from.seat}/${row.from.row.line}` : row.from));

  it("is the take that has the same words, whatever happened to the quotes", () => {
    expect(from({ text: "“Who puts a kettle on for soup?”" })).toEqual(["gpt/1"]);
    expect(from({ text: long })).toEqual(["gpt/2", "gpt/2"]);
  });

  it("is his idea when he wrote it, even when a writer has it too", () => {
    expect(from({ text: "Who puts a kettle on for soup?" }, "A kitchen.\nNonna: Who puts a kettle on for soup?")).toEqual(["idea"]);
  });

  it("is nowhere when the words changed, or when anybody could have written them", () => {
    expect(from({ text: "Who would put a kettle on for soup?" })).toEqual([undefined]);
    expect(from({ text: "Over." }, "Then he says over.")).toEqual([undefined]);
  });

  it("is only who it says, when it says so", () => {
    const seats = [seat("claude", { vendor: "anthropic" }), seat("gpt")];
    expect(from({ text: "Who puts a kettle on for soup?", from: "gpt" }, "", seats)).toEqual(["gpt/1"]);
    expect(from({ text: "Over.", from: "owner" })).toEqual(["idea"]);
    expect(from({ text: "Who puts a kettle on for soup?", from: "editor" }, "", seats)).toEqual([undefined]);
  });

  it("isn't a take that nobody finished", () => {
    expect(from({ text: "Who puts a kettle on for soup?" }, "", [seat("gpt", { state: "failed" })])).toEqual([undefined]);
  });
});

describe("the table", () => {
  const box = (width: number, height: number, left = 60) => ({ left, top: 52, right: left + width, bottom: 52 + height });

  it.each([[1380, 848, 3], [1220, 748, 3], [1220, 748, 2], [1220, 748, 1], [840, 720, 3], [390, 700, 3], [390, 700, 2]])("fits at %i by %i with %i writers", (width, height, seats) => {
    const area = box(width, height, width === 390 ? 0 : 60);
    const table = layTable(area, [45, 38], seats);
    expect(table.seats).toHaveLength(seats);
    expect(table.isPhone).toBe(width < 700);
    for (const [index, { at, along }] of table.seats.entries()) {
      expect(at[1]).toBeGreaterThan(area.top);
      // Further along the line than whoever sits before.
      expect(along).toBeGreaterThan(table.seats[index - 1]?.along ?? 0);
      for (const row of [0, 40, 79]) {
        const [x, y, length] = table.place(index, row, 80, WIDEST);
        expect(x).toBeGreaterThanOrEqual(area.left);
        expect(x + length).toBeLessThanOrEqual(area.right);
        expect(y).toBeGreaterThan(at[1]);
        expect(y).toBeLessThan(table.words);
      }
    }
    // The line ends at the editor, on the near side and above the words.
    expect(table.line.at(-1)).toEqual(table.editor);
    expect(table.editor[1]).toBeGreaterThan(table.seats[0]!.at[1] + 80);
    expect(table.editor[1]).toBeLessThan(table.words);
    expect(table.column(119, 120, WIDEST)[1]).toBeLessThan(area.bottom);
  });

  it("is one line without a corner", () => {
    const { line } = layTable(box(1380, 848), [45, 38], 3);
    const turns = line.slice(2).map(([x, y], index) => {
      const [[ax, ay], [bx, by]] = [line[index]!, line[index + 1]!];
      const turn = Math.abs(Math.atan2(y - by, x - bx) - Math.atan2(by - ay, bx - ax));
      return Math.min(turn, 2 * Math.PI - turn);
    });
    expect(Math.max(...turns)).toBeLessThan(0.5);
  });
});
