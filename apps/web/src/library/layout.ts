/** Where one tile goes. `height` is the picture's. The caption is under it. */
export type Box = { x: number; y: number; width: number; height: number; row: number };
type Row = { y: number; from: number; to: number };
export type WallLayout = { boxes: Box[]; rows: Row[]; height: number; pitch: number };

export type WallSize = { width: number; row: number; gap: number; caption: number };

const NARROWEST = 0.5;
const WIDEST = 2.6;

/** Rows of whole pictures at one height each, so nothing is cropped and both edges are straight. */
export function layoutWall(shapes: readonly number[], { width, row, gap, caption }: WallSize): WallLayout {
  const boxes: Box[] = [];
  const rows: Row[] = [];
  let y = 0;
  let from = 0;
  let sum = 0;
  const finish = (to: number, full: boolean) => {
    const room = width - gap * (to - from);
    const height = full ? room / sum : Math.min(row, room / sum);
    let x = 0;
    for (let index = from; index <= to; index += 1) {
      const wide = clamp(shapes[index] ?? 1) * height;
      boxes.push({ x, y, width: wide, height, row: rows.length });
      x += wide + gap;
    }
    rows.push({ y, from, to });
    y += height + caption;
    from = to + 1;
    sum = 0;
  };
  if (width > 0) {
    shapes.forEach((shape, index) => {
      sum += clamp(shape);
      if (sum * row + gap * (index - from) >= width) finish(index, true);
    });
    if (from < shapes.length) finish(shapes.length - 1, false);
  }
  return { boxes, rows, height: y, pitch: row + caption };
}

const clamp = (shape: number) => Math.min(WIDEST, Math.max(NARROWEST, shape));

/** The first and last tile whose row touches this stretch of the wall. `to` is before `from` when none does. */
export function tilesBetween({ rows }: WallLayout, top: number, bottom: number): { from: number; to: number } {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((rows[middle + 1]?.y ?? Number.POSITIVE_INFINITY) <= top) low = middle + 1;
    else high = middle;
  }
  let last = low;
  while ((rows[last + 1]?.y ?? Number.POSITIVE_INFINITY) < bottom) last += 1;
  return { from: rows[low]?.from ?? 0, to: rows[last]?.to ?? -1 };
}

export type Step = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

/** The tile an arrow key leads to. Up and down keep to the same column as nearly as the pictures allow. */
export function stepFrom({ boxes, rows }: WallLayout, index: number, key: Step): number {
  const last = boxes.length - 1;
  if (key === "Home") return 0;
  if (key === "End") return last;
  if (key === "ArrowLeft") return Math.max(0, index - 1);
  if (key === "ArrowRight") return Math.min(last, index + 1);
  const box = boxes[index];
  const row = box && rows[box.row + (key === "ArrowDown" ? 1 : -1)];
  if (!box || !row) return index;
  const middle = box.x + box.width / 2;
  let best = row.from;
  for (let at = row.from; at <= row.to; at += 1) if (distance(boxes[at], middle) < distance(boxes[best], middle)) best = at;
  return best;
}

const distance = (box: Box | undefined, x: number) => (box ? Math.abs(box.x + box.width / 2 - x) : Number.POSITIVE_INFINITY);
