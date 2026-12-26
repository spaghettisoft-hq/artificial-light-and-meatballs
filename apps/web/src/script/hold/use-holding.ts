import { useRef, useState } from "react";
import { prefersReducedMotion } from "../../motion";
import type { Hold } from "./model";

type Holding = {
  /** What to show, also while the scenes land. Nothing once the script is all there is. */
  hold: Hold | undefined;
  /** `covered` until the script may be seen. */
  landing: "covered" | "shown" | undefined;
  onShow: () => void;
  onEnd: () => void;
};

/**
 * From the last words to the script. Only somebody who was here when the scenes came sees them land. Whoever
 * comes back later, looks at another view or asked for less motion has the script at once.
 */
export function useHolding(now: Hold | undefined, hasScenes: boolean, isHere: boolean): Holding {
  const last = useRef<Hold>(undefined);
  const watched = useRef<string>(undefined);
  const [over, setOver] = useState<string>();
  const [shown, setShown] = useState<string>();
  if (!hasScenes) last.current = now;
  const run = hasScenes ? last.current?.run : undefined;
  // Decided once, in the moment they are there.
  if (hasScenes && last.current && watched.current !== run) {
    watched.current = run;
    if (last.current.state !== "going" || !isHere || document.hidden || prefersReducedMotion()) last.current = undefined;
  }
  const isLanding = run !== undefined && last.current !== undefined && over !== run && isHere;
  return {
    hold: hasScenes ? (isLanding ? last.current : undefined) : now,
    landing: !isLanding ? undefined : shown === run ? "shown" : "covered",
    onShow: () => setShown(run),
    onEnd: () => setOver(run),
  };
}
