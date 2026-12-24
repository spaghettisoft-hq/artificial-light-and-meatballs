import type { Stroke } from "./table";

/** Where the words of a scene stand on the wall, row by row, a little under each so nothing looks crossed out. */
export type Place = { frame: DOMRect; title: Stroke | undefined; rows: readonly Stroke[]; said: readonly Stroke[] };

let meter: CanvasRenderingContext2D | null = null;

/** A field breaks its lines by itself, so this breaks them the same way. */
function rowsIn(field: HTMLTextAreaElement): Stroke[] {
  const style = getComputedStyle(field);
  const box = field.getBoundingClientRect();
  const [left, right, top] = [style.paddingLeft, style.paddingRight, style.paddingTop].map(Number.parseFloat) as [number, number, number];
  const [high, size] = [Number.parseFloat(style.lineHeight), Number.parseFloat(style.fontSize)];
  const wide = box.width - left - right;
  meter ??= document.createElement("canvas").getContext("2d");
  if (!meter || !field.value.trim()) return [];
  meter.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const lengths: number[] = [];
  let row = "";
  for (const word of field.value.split(/\s+/)) {
    const next = row ? `${row} ${word}` : word;
    if (row && meter.measureText(next).width > wide + 0.5) {
      lengths.push(meter.measureText(row).width);
      row = word;
    } else row = next;
  }
  lengths.push(meter.measureText(row).width);
  return lengths.map((length, index) => [box.left + left, box.top + top + high * (index + 0.5) + size * 0.42, Math.min(wide, length)]);
}

function textIn(element: Element | null, bottom: number): Stroke[] {
  if (!element) return [];
  const range = document.createRange();
  range.selectNodeContents(element);
  const rows = new Map<number, DOMRect[]>();
  for (const box of range.getClientRects?.() ?? []) rows.set(Math.round(box.top), [...(rows.get(Math.round(box.top)) ?? []), box]);
  return [...rows.values()].flatMap((boxes): Stroke[] => {
    const [left, right] = [Math.min(...boxes.map((box) => box.left)), Math.max(...boxes.map((box) => box.right))];
    const y = Math.max(...boxes.map((box) => box.bottom)) - 1;
    return y < bottom ? [[left, y, right - left]] : [];
  });
}

/** The scenes on the wall that begin above the end of the window, in order. The others are a scroll away. */
export function placesOn(wall: ParentNode): Place[] {
  return [...wall.querySelectorAll<HTMLElement>("[data-card]")].flatMap((card): Place[] => {
    const [frame, words] = [card.querySelector(".card-frame"), card.querySelector(".card-words")];
    if (!frame || !words) return [];
    const [picture, box] = [frame.getBoundingClientRect(), words.getBoundingClientRect()];
    const title = card.querySelector<HTMLTextAreaElement>(".card-head textarea");
    const fields = [...words.querySelectorAll<HTMLTextAreaElement>("textarea")].filter((field) => !field.closest(".speaker"));
    return [{
      frame: picture,
      title: title ? rowsIn(title)[0] : undefined,
      rows: fields.flatMap(rowsIn).filter(([, y]) => y > box.top && y < box.bottom - 4),
      said: textIn(card.querySelector(".frame-words"), picture.bottom - 4),
    }];
  });
}
