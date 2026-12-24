/** What is in front on the page: the sheet that is open, or the film on the full screen, or else all of it. Nothing outside of it can be touched. */
export function inFront(): HTMLElement {
  const open = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter((dialog) => {
    try {
      return dialog.matches(":modal");
    } catch {
      return true;
    }
  });
  return open.at(-1) ?? (document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body);
}

/**
 * Where he has to be in the page himself. In a small surface that is open, such as the pictures to choose from, he
 * is a part of it, because the browser shuts it at a press anywhere else.
 */
export function hostNow(): HTMLElement {
  const front = inFront();
  const open = [...front.querySelectorAll<HTMLElement>("[popover=auto]")].filter((surface) => {
    try {
      return surface.matches(":popover-open");
    } catch {
      return false;
    }
  });
  return open.at(-1) ?? front;
}
