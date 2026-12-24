type Child = Node | string | undefined | false;

/** Makes an element with a class and children. Text is always set as text, never as HTML. */
export function el(tag: string, className: string, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) if (child) node.append(child);
  return node;
}

/** The same, but nothing at all when the text is missing or blank. */
export function text(tag: string, className: string, value: string | undefined): HTMLElement | undefined {
  return value?.trim() ? el(tag, className, value) : undefined;
}

/** Names the words an element holds, so they can be typed on the picture itself. */
export function slot(name: string, node: HTMLElement | undefined): HTMLElement | undefined {
  if (node) node.dataset.slot = name;
  return node;
}
