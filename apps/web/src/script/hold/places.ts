import type { Stroke } from "./table";

/** Where the words of a scene stand in the script, row by row, a little under each so nothing looks crossed out. */
export type Place = { title: Stroke | undefined; rows: readonly Stroke[] };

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

/** The scenes that begin above the end of the page, in order. The others are a scroll away. */
export function placesOn(page: HTMLElement): Place[] {
  const end = page.getBoundingClientRect().bottom;
  return [...page.querySelectorAll<HTMLElement>("[data-scene]")].flatMap((scene): Place[] => {
    if (scene.getBoundingClientRect().top >= end) return [];
    const title = scene.querySelector<HTMLTextAreaElement>(".field-title textarea");
    const fields = [...scene.querySelectorAll<HTMLTextAreaElement>(":is(.field-action, .field-line) textarea")];
    return [{ title: title ? rowsIn(title)[0] : undefined, rows: fields.flatMap(rowsIn).filter(([, y]) => y < end - 4) }];
  });
}
