/**
 * For tests only. jsdom hides whatever is a popover, and can't show one. Here one that is shown is just an element, and Escape puts
 * it away, as a browser does.
 */
const shown = new Set<Element>();
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    shown.add(this);
    this.removeAttribute("popover");
  },
  hidePopover(this: HTMLElement) {
    shown.delete(this);
  },
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  for (const element of [...shown]) {
    shown.delete(element);
    element.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }));
  }
});
export {};
