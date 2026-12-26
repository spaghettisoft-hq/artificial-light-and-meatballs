import { WIDEST } from "./rows";

export type Spot = readonly [x: number, y: number];
/** A line of light: where it begins, how long it is, and how high. */
export type Stroke = readonly [x: number, y: number, length: number];
export type Box = { left: number; top: number; right: number; bottom: number };

/** Where everything is, in pixels of the window. */
export type Table = {
  isPhone: boolean;
  /** The one line, point by point, and how far along each is. */
  line: readonly Spot[];
  along: readonly number[];
  lens: Spot;
  /** Where each mark is on the line, and how far along. */
  seats: readonly { at: Spot; along: number }[];
  editor: Spot;
  markSize: number;
  /** Where the words begin. */
  words: number;
  place: (seat: number, row: number, rows: number, length: number) => Stroke;
  column: (row: number, rows: number, length: number) => Stroke;
  /** The same column once it is cut: at the side, so its scenes have room. */
  script: (row: number, rows: number, length: number) => Stroke;
  /** Where so many scenes stand in their frames. `shape` is how wide the film is for its height. */
  sheet: (scenes: number, shape: number) => Frame[];
};

export type Frame = { x: number; y: number; wide: number; high: number };

/** How square the table is. 2 is an ellipse, and with more the far side gets flatter, so nobody sits low. */
const SQUARE = 2.7;
const SHEETS = 3;
const GUTTER = 56;

/**
 * One line out of the lens, along the far side of a table and past everybody who writes, round its end, and back
 * along the near side to the editor.
 */
export function layTable(box: Box, lens: Spot, seats: number): Table {
  const isPhone = box.right - box.left < 700;
  const [pad, size] = isPhone ? [18, 26] : [40, 46];
  const wide = Math.min(1180, box.right - box.left);
  const left = (box.left + box.right - wide) / 2 + pad;
  const right = left + wide - 2 * pad;
  const column = (right - left - GUTTER * (seats - 1)) / Math.max(1, seats);
  const middles = Array.from({ length: seats }, (_, seat) => (isPhone ? left + 30 + (seats === 1 ? 0.5 : seat / (seats - 1)) * (right - left - 60) : left + seat * (column + GUTTER) + size / 2));

  const tall = isPhone ? 58 : 84;
  const [end, start] = isPhone ? [box.right + 34, left - 60] : [right + 8, left - 210];
  const [cx, cy, rx] = [(start + end) / 2, box.top + (isPhone ? 88 : 132), (end - start) / 2];
  const far = (x: number): number => cy - tall * Math.max(0, 1 - Math.abs((x - cx) / rx) ** SQUARE) ** (1 / SQUARE);

  const first = middles[0] ?? cx;
  const joins: Spot = [first - size / 2 - (isPhone ? 7 : 14), far(first - size / 2 - (isPhone ? 7 : 14))];
  const slope = (far(joins[0] + 2) - joins[1]) / 2;
  const reach = isPhone ? 22 : 108;
  const bends: readonly [Spot, Spot] = [isPhone ? [lens[0] - 6, lens[1] + 36] : [lens[0] + 34, lens[1] + 46], [joins[0] - reach, joins[1] - slope * reach]];
  const line: Spot[] = curve(lens, bends, joins);
  const editorX = isPhone ? cx - 20 : first;
  let editor: Spot = joins;
  let isRound = false;
  for (const [x, y] of rim(cx, cy, rx, tall)) {
    if (!isRound && x <= joins[0]) continue;
    isRound = true;
    if (y >= cy && x <= editorX) {
      editor = [editorX, y];
      line.push(editor);
      break;
    }
    line.push([x, y]);
  }
  const along = [0];
  for (const [index, [x, y]] of line.entries()) if (index > 0) along.push((along[index - 1] ?? 0) + Math.hypot(x - (line[index - 1]?.[0] ?? x), y - (line[index - 1]?.[1] ?? y)));

  const words = cy + tall + (isPhone ? 44 : 64);
  const [sheet, gap] = isPhone ? [20, 4] : [Math.min(62, (column - size - 44) / SHEETS - 11), 12];
  const [depth, top] = isPhone ? [54, cy - 15] : [90, cy - 37];
  /** Three sheets for each writer. A longer take has closer rows. */
  const place = (seat: number, row: number, rows: number, length: number): Stroke => {
    const deep = Math.max(isPhone ? 25 : 27, Math.ceil(rows / SHEETS));
    const [middle = cx, down] = [middles[seat], (row % deep) / deep];
    const from = isPhone ? middle - (sheet * SHEETS + gap * (SHEETS - 1)) / 2 : middle + size / 2 + 22;
    // Whatever is further away is closer to the middle.
    const lean = (x: number): number => x + (x - cx) * (down - 0.55) * (isPhone ? 0.05 : 0.075);
    const x = from + Math.floor(row / deep) * (sheet + gap);
    return [lean(x), top + down * depth, lean(x + sheet * Math.min(1, length / WIDEST)) - lean(x)];
  };
  const across = isPhone ? right - left : Math.min(300, (right - left - 2 * GUTTER) / 3);
  const [columnTop, columnDepth] = isPhone ? [words - 8, box.bottom - words - 130] : [words + 4, box.bottom - words - 84];
  const third = isPhone ? (right - left) * 0.34 : Math.min(300, (right - left - 2 * GUTTER) / 3);
  const [scriptTop, scriptDepth] = isPhone ? [columnTop, columnDepth] : [words + HEAD, box.bottom - words - HEAD - 92];
  const from = isPhone ? left + third + 18 : left + (right - left - 2 * GUTTER) / 3 + GUTTER;
  return {
    isPhone, line, along, lens, editor, words, place,
    markSize: size,
    seats: middles.map((x) => ({ at: [x, far(x)], along: along[line.findIndex(([px], index) => index > CURVE && px >= x)] ?? 0 })),
    column: (row, rows, length) => [(left + right) / 2 - across / 2, columnTop + row * Math.min(isPhone ? 4 : 4.6, columnDepth / Math.max(1, rows)), across * Math.min(1, length / WIDEST)],
    script: (row, rows, length) => [left, scriptTop + row * Math.min(isPhone ? 4 : 4.6, scriptDepth / Math.max(1, rows)), third * Math.min(1, length / WIDEST)],
    sheet: (scenes, shape) => laySheet({ left: from, top: scriptTop, right, bottom: scriptTop + scriptDepth }, scenes, shape, isPhone ? 0 : FOOT),
  };
}

/** Room for the words above the scenes, and for the number and the title under each. */
const HEAD = 74;
const FOOT = 17;
const LARGEST = 220;

/** As large as all of them fit, side by side. */
function laySheet({ left, top, right, bottom }: Box, scenes: number, shape: number, foot: number): Frame[] {
  const gap = foot > 0 ? 14 : 7;
  let best = { across: 1, wide: 0 };
  for (let across = 1; across <= Math.max(1, scenes); across++) {
    const deep = Math.ceil(scenes / across);
    const wide = Math.min(LARGEST, (right - left - gap * (across - 1)) / across, ((bottom - top - gap * (deep - 1)) / deep - foot) * shape);
    if (wide > best.wide) best = { across, wide };
  }
  const { across, wide } = best;
  const high = wide / shape;
  return Array.from({ length: scenes }, (_, index) => ({ x: left + (index % across) * (wide + gap), y: top + Math.floor(index / across) * (high + foot + gap), wide, high }));
}

const CURVE = 60;

function curve([ax, ay]: Spot, [[bx, by], [cx, cy]]: readonly [Spot, Spot], [dx, dy]: Spot): Spot[] {
  return Array.from({ length: CURVE + 1 }, (_, index): Spot => {
    const t = index / CURVE;
    const u = 1 - t;
    const at = (a: number, b: number, c: number, d: number): number => u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d;
    return [at(ax, bx, cx, dx), at(ay, by, cy, dy)];
  });
}

/** Once round, from the left end along the far side. */
function rim(cx: number, cy: number, rx: number, ry: number): Spot[] {
  const bent = (value: number): number => Math.sign(value) * Math.abs(value) ** (2 / SQUARE);
  return Array.from({ length: 900 }, (_, index): Spot => {
    const angle = (index / 900) * Math.PI * 2;
    return [cx - rx * bent(Math.cos(angle)), cy - ry * bent(Math.sin(angle))];
  });
}
