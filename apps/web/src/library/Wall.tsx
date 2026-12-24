import { type RefObject, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { fly, prefersReducedMotion } from "../motion";
import type { EntityOf } from "../protocol";
import { keptScroll } from "../shell/scroll";
import type { Incoming } from "../store";
import { shapeOf } from "../media";
import { IncomingTile } from "./IncomingTile";
import { type Box, layoutWall, type Step, stepFrom, tilesBetween, type WallLayout } from "./layout";
import { Tile, type TileActions } from "./Tile";

const GAP = 12;
const CAPTION = 58;
/** How far past the screen tiles are kept ready, so a fast flick never shows a gap. */
const SPARE = 900;

export type WallHandle = {
  /** Brings a tile on screen and returns it. */
  reveal: (id: string, focus?: boolean) => HTMLElement | null;
  step: (from: string | null, key: Step) => string | null;
};

type WallProps = {
  incoming: readonly Incoming[];
  assets: readonly EntityOf<"asset">[];
  selected: ReadonlySet<string>;
  current: string | null;
  actions: TileActions;
  scroller: RefObject<HTMLElement | null>;
  scrollName: string;
  handle: RefObject<WallHandle | null>;
};

/** Every file, in rows with straight edges. Only the tiles near the screen exist, so 5,000 scroll like 50. */
export function Wall({ incoming, assets, selected, current, actions, scroller, scrollName, handle }: WallProps) {
  const list = useRef<HTMLUListElement>(null);
  const [width, setWidth] = useState(0);
  const [near, setNear] = useState({ from: 0, to: -1 });
  const ids = useMemo(() => [...incoming, ...assets].map(({ id }) => id), [incoming, assets]);
  const layout = useMemo(() => {
    const shapes = [...incoming.map(({ mime }) => (/^(image|video|audio)/.test(mime) ? 16 / 9 : 4 / 5)), ...assets.map(({ data }) => shapeOf(data))];
    return layoutWall(shapes, { width, row: rowFor(width), gap: GAP, caption: CAPTION });
  }, [incoming, assets, width]);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return undefined;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const box = scroller.current;
    const wall = list.current;
    if (!box || !wall) return undefined;
    const look = () => {
      const top = box.scrollTop - wall.offsetTop;
      // The search bar gets a ground of its own once pictures slide under it.
      box.toggleAttribute("data-scrolled", box.scrollTop > 48);
      const next = tilesBetween(layout, top - SPARE, top + box.clientHeight + SPARE);
      setNear((old) => (old.from === next.from && old.to === next.to ? old : next));
    };
    look();
    box.addEventListener("scroll", look, { passive: true });
    window.addEventListener("resize", look);
    return () => {
      box.removeEventListener("scroll", look);
      window.removeEventListener("resize", look);
    };
  }, [layout, scroller]);

  // The page has no height until the wall knows its width, so its place comes back here.
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current || layout.height === 0 || !scroller.current) return;
    placed.current = true;
    scroller.current.scrollTop = keptScroll(scrollName);
  }, [layout, scroller, scrollName]);

  useGlide(list, ids, layout, width);

  useImperativeHandle(handle, () => ({
    reveal: (id, focus = false) => {
      const box = layout.boxes[ids.indexOf(id)];
      const page = scroller.current;
      if (!box || !page || !list.current) return null;
      const top = list.current.offsetTop + box.y;
      const bottom = top + box.height + CAPTION;
      if (top < page.scrollTop + 80) page.scrollTop = top - 80;
      else if (bottom > page.scrollTop + page.clientHeight - 24) page.scrollTop = bottom - page.clientHeight + 24;
      // A far tile does not exist until the wall has looked again, and it is wanted now.
      const start = page.scrollTop - list.current.offsetTop;
      flushSync(() => setNear(tilesBetween(layout, start - SPARE, start + page.clientHeight + SPARE)));
      const tile = list.current.querySelector<HTMLElement>(`[data-tile="${CSS.escape(id)}"]`);
      if (focus) tile?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
      return tile;
    },
    step: (from, key) => ids[from === null ? 0 : stepFrom(layout, Math.max(0, ids.indexOf(from)), key)] ?? null,
  }));

  const shown = [];
  for (let index = near.from; index <= Math.min(near.to, ids.length - 1); index += 1) {
    const box = layout.boxes[index];
    const id = ids[index];
    if (!box || id === undefined) continue;
    const arriving = incoming[index];
    if (arriving) shown.push(<IncomingTile key={id} incoming={arriving} box={box} />);
    else shown.push(<Tile key={id} id={id} box={box} selected={selected.has(id)} current={id === (current ?? ids[0])} actions={actions} />);
  }
  return (
    <ul className="wall" ref={list} style={{ height: layout.height }} data-selecting={selected.size > 0 ? "" : undefined}>
      {shown}
    </ul>
  );
}

/** Two across on a phone, about five on a desk. */
const rowFor = (width: number) => (width < 480 ? 96 : Math.min(220, 128 + width * 0.045));

/** Tiles slide to their new places when the list changes. The old layout knows where each one was. */
function useGlide(list: RefObject<HTMLElement | null>, ids: readonly string[], layout: WallLayout, width: number): void {
  const last = useRef<{ boxes: Map<string, Box>; ids: readonly string[]; width: number } | null>(null);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { boxes: new Map(layout.boxes.map((box, index) => [ids[index] ?? "", box])), ids, width };
    if (!before || before.ids === ids || before.width !== width || width === 0 || !list.current) return;
    const { left, top } = list.current.getBoundingClientRect();
    for (const tile of list.current.querySelectorAll<HTMLElement>("[data-tile]")) {
      const id = tile.dataset.tile ?? "";
      const was = before.boxes.get(id);
      const now = last.current.boxes.get(id);
      if (!now) continue;
      const visible = (box: Box) => top + box.y < window.innerHeight && top + box.y + box.height > 0;
      if (was && (was.x !== now.x || was.y !== now.y) && visible(was)) {
        fly(tile, { left: left + was.x, top: top + was.y, width: was.width, height: was.height });
      } else if ((!was || !visible(was)) && visible(now) && !prefersReducedMotion()) {
        tile.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      }
    }
  }, [list, ids, layout, width]);
}
