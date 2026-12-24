import { type RefObject, useLayoutEffect, useRef, useState } from "react";

/** The field he was in is being taken away right now. Only one that comes in its place in the same moment may have the caret. */
let isLooking = false;

/**
 * The prompt and the wish are one draft in two places. When a picture or a round arrives from elsewhere, one
 * field gives way to the other. His caret goes along, or the rest of his words would press shortcuts.
 */
export function useCarriedCaret(field: RefObject<HTMLTextAreaElement | null>) {
  const [isIn, setIn] = useState(false);
  const inside = useRef(false);
  const isDue = useRef(false);
  useLayoutEffect(() => {
    if (isLooking) {
      isLooking = false;
      isDue.current = true;
      // The field may only be on the page when somebody is in it.
      setIn(true);
    }
    return () => {
      isLooking = inside.current;
      queueMicrotask(() => (isLooking = false));
    };
  }, []);
  useLayoutEffect(() => {
    const element = field.current;
    if (!isDue.current || !element) return;
    isDue.current = false;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  });
  const enter = () => {
    inside.current = true;
    setIn(true);
  };
  const leave = () => {
    inside.current = false;
    setIn(false);
  };
  return { isIn, enter, leave };
}
