/**
 * Where the caret is inside a wrapped text field. Browsers do not say, so a hidden copy of the
 * field, set the same way, is measured instead. It costs one layout for an arrow key and nothing else.
 */
type Edge = "first" | "last";

const COPIED = ["font", "letterSpacing", "wordSpacing", "padding", "textTransform", "textAlign", "textIndent"] as const;

let mirror: HTMLDivElement | null = null;

function copyOf(field: HTMLTextAreaElement): Text {
  if (!mirror) {
    mirror = document.createElement("div");
    mirror.setAttribute("aria-hidden", "true");
    mirror.style.cssText = "position:fixed;top:0;visibility:hidden;pointer-events:none;white-space:pre-wrap;overflow-wrap:anywhere;box-sizing:border-box";
    document.body.append(mirror);
  }
  const style = getComputedStyle(field);
  for (const property of COPIED) mirror.style[property] = style[property];
  const { left, width } = field.getBoundingClientRect();
  mirror.style.left = `${left}px`;
  mirror.style.width = `${width}px`;
  // The last character gives the end of the text a place to measure.
  const text = document.createTextNode(`${field.value}​`);
  mirror.replaceChildren(text);
  return text;
}

function pointAt(text: Text, offset: number): { x: number; y: number } {
  const range = document.createRange();
  range.setStart(text, offset);
  range.setEnd(text, offset + 1);
  if (typeof range.getClientRects !== "function") return { x: 0, y: 0 };
  const [rect] = range.getClientRects();
  return rect ? { x: rect.left, y: rect.top + rect.height / 2 } : { x: 0, y: 0 };
}

const isSameLine = (a: { y: number }, b: { y: number }) => Math.abs(a.y - b.y) < 6;

/** The caret's column when it is on the first or last line that shows, or null when it is not. */
export function columnAtEdge(field: HTMLTextAreaElement, edge: Edge): number | null {
  if (field.selectionStart !== field.selectionEnd) return null;
  const text = copyOf(field);
  const caret = pointAt(text, field.selectionStart);
  const end = pointAt(text, edge === "first" ? 0 : field.value.length);
  return isSameLine(caret, end) ? caret.x : null;
}

/** The place in a field's first or last line that is closest to a column. */
export function offsetAtColumn(field: HTMLTextAreaElement, edge: Edge, x: number): number {
  const text = copyOf(field);
  const { length } = field.value;
  const step = edge === "first" ? 1 : -1;
  let best = edge === "first" ? 0 : length;
  const start = pointAt(text, best);
  let nearest = Math.abs(start.x - x);
  for (let at = best + step; at >= 0 && at <= length; at += step) {
    const point = pointAt(text, at);
    if (!isSameLine(point, start)) break;
    const distance = Math.abs(point.x - x);
    if (distance < nearest) {
      nearest = distance;
      best = at;
    }
  }
  return best;
}
