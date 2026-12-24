import { useEffect, useRef, useState } from "react";
import type { About } from "../protocol/splicey";
import { usePlace } from "../shell/router";
import { useStore } from "../store";
import { tryLook } from "./map";
import type { Seen } from "./map/look";
import type { Box } from "./place";

const MOST = 6;
/** By then a page he went to is there, and so is what just changed. */
const LATER_MS = 600;
/** A smaller step is nothing to get out of the way for. */
const ENOUGH_PX = 16;

/** What he talks about lights up on the page for as long as he is up. What isn't on the screen doesn't. */
export function Lit({ about, onMove }: { about: readonly About[]; /** Where they are, so that he doesn't stand on them. */ onMove: (boxes: readonly Box[]) => void }) {
  const store = useStore();
  const place = usePlace();
  const [seen, setSeen] = useState<readonly Seen[]>([]);
  const names = JSON.stringify(about);
  const rings = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const look = () => {
      const all = tryLook(store)?.seen ?? new Map<string, Seen>();
      const meant = (JSON.parse(names) as About[]).flatMap((one) => ("name" in one ? all.get(one.name) : [...all.values()].find(({ thing }) => thing.id === one.id)) ?? []);
      setSeen([...new Set(meant)].filter(({ box }) => box.w > 0).slice(0, MOST));
    };
    look();
    const timer = setTimeout(look, LATER_MS);
    return () => clearTimeout(timer);
  }, [store, names, place]);
  // They stay on it while the page scrolls and moves, without the page drawing anything again.
  useEffect(() => {
    if (seen.length === 0) return undefined;
    let frame = 0;
    let told = "";
    const follow = () => {
      const boxes: Box[] = [];
      seen.forEach(({ element, box }, index) => {
        const ring = rings.current?.children[index];
        if (!(ring instanceof HTMLElement)) return;
        const at = element?.getBoundingClientRect() ?? new DOMRect(box.x, box.y, box.w, box.h);
        ring.hidden = at.width === 0;
        ring.style.transform = `translate(${at.left}px, ${at.top}px)`;
        ring.style.width = `${at.width}px`;
        ring.style.height = `${at.height}px`;
        if (at.width > 0) boxes.push({ x: at.left, y: at.top, w: at.width, h: at.height });
      });
      const next = JSON.stringify(boxes.map(({ x, y, w, h }) => [x, y, w, h].map((each) => Math.round(each / ENOUGH_PX))));
      if (next !== told) onMove(boxes);
      told = next;
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      onMove([]);
    };
  }, [seen, onMove]);
  return <div ref={rings} className="splicey-lit" aria-hidden="true">{seen.map(({ key }) => <i key={key} />)}</div>;
}
