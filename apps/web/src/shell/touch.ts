/**
 * What a phone or a tablet needs that CSS cannot say alone. Call it once, before the first render.
 *
 * `data-touch` on the root says nothing can hover. Safari holds back the first tap on anything
 * whose hover style shows something new, so vite.config.ts turns every `:hover` off under it.
 *
 * `data-keyboard` and `--keyboard` say how much of the page the on-screen keyboard covers. An
 * iPhone lays it over the page and scrolls the whole app out of the way. Here the app gets the part
 * that is left, so its bars stay put and its own lists scroll to the end.
 */
export function adaptToTouch(): void {
  const root = document.documentElement;
  const touch = matchMedia("(hover: none)");
  const mark = () => root.toggleAttribute("data-touch", touch.matches);
  mark();
  touch.addEventListener("change", mark);

  const view = window.visualViewport;
  if (!view) return;
  const measure = () => {
    // Safari has fields of its own, such as Find on Page. The page stays as it is for those.
    const covered = isWriting() ? coveredHeight(root.clientHeight, view) : 0;
    const isOpen = covered > 0;
    const changed = root.style.getPropertyValue("--keyboard") !== `${covered}px`;
    root.toggleAttribute("data-keyboard", isOpen);
    root.style.setProperty("--keyboard", `${covered}px`);
    if (!isOpen) return;
    // Safari has already scrolled the page for a layout that is gone.
    window.scrollTo(0, 0);
    if (changed) document.activeElement?.scrollIntoView({ block: "nearest" });
  };
  view.addEventListener("resize", measure);
  view.addEventListener("scroll", measure);
  // The keyboard can come or go while he is in another app, and nobody says so.
  document.addEventListener("visibilitychange", measure);
}

function isWriting(): boolean {
  const field = document.activeElement;
  // The words on a card are typed on the card itself.
  if (field instanceof HTMLElement && field.isContentEditable) return true;
  return (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) && !field.readOnly;
}

export const isTouch = (): boolean => document.documentElement.hasAttribute("data-touch");

/** A hardware keyboard leaves a thin bar of tools. The page can live with that. */
const SMALLEST_KEYBOARD = 120;

/** A phone on its side can have nothing left at all. The app keeps the height of the line he is on. */
const ONE_LINE = 56;

/** Pinching in also makes the visible part smaller, and nothing covers the page then. */
export function coveredHeight(pageHeight: number, view: { height: number; scale: number }): number {
  const covered = Math.round(pageHeight - view.height * view.scale);
  return covered >= SMALLEST_KEYBOARD ? Math.min(covered, pageHeight - ONE_LINE) : 0;
}
