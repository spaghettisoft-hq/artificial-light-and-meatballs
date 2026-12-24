import type { Rect } from "./flip";

export type Axis = "x" | "y" | "grid";
export type Offset = { x: number; y: number };

const center = (slot: Rect, by: Offset = { x: 0, y: 0 }) => ({
  x: slot.left + slot.width / 2 + by.x,
  y: slot.top + slot.height / 2 + by.y,
});

/**
 * Where the dragged card would land, from where its center is now. It counts the cards that stay, so
 * the ones that travel with it, `group`, make no difference.
 */
export function targetIndex(slots: readonly Rect[], from: number, by: Offset, axis: Axis, group: readonly number[] = [from]): number {
  const dragged = slots[from];
  if (!dragged) return from;
  const at = center(dragged, by);

  if (axis === "grid") {
    let best = from;
    let nearest = Number.POSITIVE_INFINITY;
    slots.forEach((slot, index) => {
      const point = center(slot);
      const distance = Math.hypot(point.x - at.x, point.y - at.y);
      if (distance < nearest) {
        nearest = distance;
        best = index;
      }
    });
    // The card in his hand takes the place under it, with the others before and after.
    return Math.max(0, Math.min(best - group.indexOf(from), slots.length - group.length));
  }

  let index = 0;
  slots.forEach((slot, each) => {
    if (group.includes(each)) return;
    // A neighbor gives way once the card's leading edge passes the neighbor's middle.
    const middle = center(slot)[axis];
    const half = (axis === "x" ? dragged.width : dragged.height) / 2;
    const edge = each > from ? at[axis] + half : at[axis] - half;
    if (middle < edge) index += 1;
  });
  return index;
}

/** The order after `group` goes in at `to`, counted among the rest. */
export function reorder<T>(items: readonly T[], group: readonly T[], to: number): T[] {
  return items.filter((item) => !group.includes(item)).toSpliced(to, 0, ...group);
}

/** How far each card moves so that the dragged ones can land at `to`. */
export function plan(slots: readonly Rect[], group: readonly number[], to: number, axis: Axis): Offset[] {
  const order = reorder(slots.map((_, index) => index), group, to);
  const shifts: Offset[] = slots.map(() => ({ x: 0, y: 0 }));

  if (axis === "grid") {
    order.forEach((old, index) => {
      const start = slots[old];
      const end = slots[index];
      if (start && end) shifts[old] = { x: end.left - start.left, y: end.top - start.top };
    });
    return shifts;
  }

  const [first, second] = slots;
  if (!first || !second) return shifts;
  const start = (slot: Rect) => (axis === "x" ? slot.left : slot.top);
  const size = (slot: Rect) => (axis === "x" ? slot.width : slot.height);
  const gap = start(second) - start(first) - size(first);
  let cursor = start(first);
  for (const old of order) {
    const slot = slots[old];
    if (!slot) continue;
    const by = cursor - start(slot);
    shifts[old] = axis === "x" ? { x: by, y: 0 } : { x: 0, y: by };
    cursor += size(slot) + gap;
  }
  return shifts;
}
