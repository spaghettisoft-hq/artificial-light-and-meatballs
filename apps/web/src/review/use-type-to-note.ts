import { useEffect, useRef } from "react";
import type { FilmPlayer } from "../player";
import { isKeyboardHeld } from "../shell/commands";
import { isTyping } from "../ui";

/** After J, K or L these keys keep steering the film for this long, even while it is stopped. */
const STEERING_MS = 8000;
/** Two letters this close together are one word being typed. */
const ONE_WORD_MS = 200;
/** What comes after an N in English. "Not", "Needs", "Nice". */
const AFTER_N = /^[aeiouy]$/;

/**
 * While the film is stopped, letters write a note. While it plays, they are keys. So he can stop and
 * just say it, and the first letter counts.
 *
 * Two letters need care. K then L is how an editor stops and goes on, so J, K and L keep working for
 * a while after he used one. And N opens an empty note, but "Not funny" typed in one go starts with
 * an N too.
 */
export function useTypeToNote(player: FilmPlayer, open: () => void): void {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    let steered = -Infinity;
    let openedByN = -Infinity;
    const onKey = (event: KeyboardEvent) => {
      const { key, timeStamp } = event;
      const isLetter = /^\p{L}$/u.test(key) && !event.metaKey && !event.ctrlKey && !event.altKey;
      if (!isLetter || event.isComposing || isKeyboardHeld()) return;
      if (isTyping(event.target)) {
        // Typed into the field, so the caret and the browser's own undo know about it.
        if (timeStamp - openedByN < ONE_WORD_MS && AFTER_N.test(key)) document.execCommand("insertText", false, "n");
        openedByN = -Infinity;
        return;
      }
      if (document.querySelector("dialog[open], [popover]:popover-open:not(.tooltip, .splicey-mark)")) return;
      const isStopped = player.getState().status !== "playing";
      if (/^[jkl]$/.test(key)) {
        const steering = !isStopped || timeStamp - steered < STEERING_MS;
        if (steering) steered = timeStamp;
        if (steering) return;
      }
      if (!isStopped) return;
      // The letter lands in the note, because the note has the caret by the time it is typed.
      event.stopPropagation();
      latest.current();
      if (key !== "n") return;
      event.preventDefault();
      if (!event.repeat) openedByN = timeStamp;
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [player]);
}
