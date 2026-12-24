/** Where each word is on screen. The space at the end of a line hangs past it, and nobody sees that. */
export function wordBoxes(node: HTMLElement): DOMRect[] {
  const range = document.createRange();
  const boxes: DOMRect[] = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    for (const { index, 0: word } of (text.textContent ?? "").matchAll(/\S+/gu)) {
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      boxes.push(...range.getClientRects());
    }
  }
  return boxes;
}

/** Whether letters lie on a shape or a picture, and whether any lie beside it. A hair of either doesn't count. */
export function whereOn(words: HTMLElement, shape: HTMLElement): { on: boolean; off: boolean } {
  const { left, top, width, height } = shape.getBoundingClientRect();
  const { borderTopLeftRadius, borderTopWidth } = getComputedStyle(shape);
  const isRound = borderTopLeftRadius === "50%";
  /** How thick the line of a ring or a frame is. Nothing for a shape that is full. */
  const line = Number.parseFloat(borderTopWidth) * (width / (shape.offsetWidth || width));
  const isInside = (x: number, y: number, by: number): boolean => {
    const [across, down] = [width / 2 - by, height / 2 - by];
    const [dx, dy] = [(x - left - width / 2) / across, (y - top - height / 2) / down];
    return across > 0 && down > 0 && (isRound ? Math.hypot(dx, dy) <= 1 : Math.max(Math.abs(dx), Math.abs(dy)) <= 1);
  };
  // A thin line through a word leaves it readable.
  const isThin = line > 0 && line < Math.min(width, height) * 0.03;
  const isOn = (x: number, y: number): boolean => width > 0 && !isThin && isInside(x, y, 0) && !(line > 0 && isInside(x, y, line));
  // The box of a word is taller than its letters.
  const dots = wordBoxes(words).flatMap((box) => Array.from({ length: 72 }, (_, dot) => isOn(box.left + (box.width * ((dot % 24) + 0.5)) / 24, box.top + box.height * (0.3 + 0.2 * Math.floor(dot / 24)))));
  const share = dots.filter(Boolean).length / (dots.length || 1);
  return { on: share > 0.04, off: share < 0.96 };
}
