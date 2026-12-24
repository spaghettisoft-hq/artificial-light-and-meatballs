/** Watches an element's size. Returns the way to stop. Quietly does nothing where it cannot. */
export function observeSize(element: Element, changed: () => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  const observer = new ResizeObserver(changed);
  observer.observe(element);
  return () => observer.disconnect();
}
