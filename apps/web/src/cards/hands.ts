import { useEffect } from "react";
import { isTyping } from "../ui/keys";

/** A button he pressed keeps no focus, or the next Return would press it again on another card. */
export const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** True while he holds a key that types nothing here. */
export function useHeld(key: string, set: (isHeld: boolean) => void): void {
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === key && !event.metaKey && !event.ctrlKey && !event.altKey && !isTyping(event.target)) set(true);
    };
    const up = (event: KeyboardEvent) => event.key.toLowerCase() === key && set(false);
    const lose = () => set(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", lose);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", lose);
    };
  }, [key, set]);
}
