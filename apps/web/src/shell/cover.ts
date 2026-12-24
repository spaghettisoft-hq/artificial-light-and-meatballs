import { type RefObject, useEffect } from "react";

/** While an element fills the screen, nothing behind it can be reached, by Tab or by a screen reader. */
export function useCover(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const hidden: HTMLElement[] = [];
    for (let at = root.current; at?.parentElement; at = at.parentElement) {
      for (const other of at.parentElement.children) {
        if (other !== at && other instanceof HTMLElement && !other.inert) hidden.push(other);
      }
    }
    for (const other of hidden) other.inert = true;
    return () => {
      for (const other of hidden) other.inert = false;
    };
  }, [root]);
}
