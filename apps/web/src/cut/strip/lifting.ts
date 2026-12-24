import { cssSprings, prefersReducedMotion } from "../../motion";
import type { StripGrip, StripPoint, StripSurface } from "../../player";
import { move, moveBehind } from "../edit/moves";
import { type Edit, shotsOf } from "../edit/shots";
import type { Bench, Making } from "./bench";

/** A long shot is folded to this many pixels, so that it can be carried. */
const WIDEST = 200;
const LEAN = 0.05;
const MOST_LEAN = 7;

type LiftHooks = {
  onStart: () => void;
  /** The order changed under the hand. */
  onOrder: (before: Edit, after: Edit) => void;
  onDone: () => void;
};

/** Picks a shot up out of the strip and carries it. The others make room before he lets go. */
export function liftGrip(id: string, from: StripPoint, bench: Bench, surface: StripSurface, hooks: LiftHooks): StripGrip | undefined {
  const start = bench.edit;
  const shot = start && shotsOf(start).find(({ section }) => section.id === id);
  if (!start || !shot || start.sections.length < 2) return undefined;
  const { view, bands } = surface;
  const first = start.sections.findIndex((each) => each.id === id);
  let order = start;
  let index = first;
  let piece: Piece | undefined;
  const make: Making = (edit) => moveBehind(edit, id, order.sections[index - 1]?.id, index);
  return {
    begin() {
      hooks.onStart();
      piece = new Piece(surface, view.toX(shot.was.at), view.toX(shot.was.at + shot.was.frames), from);
    },
    move({ point }) {
      piece?.carry(point);
      const wanted = placeFor(order, id, view.toFrame(point.x));
      if (wanted === index) return;
      const before = order;
      index = wanted;
      order = move(start, id, index);
      bench.preview(make, start);
      hooks.onOrder(before, order);
      const now = shotsOf(order).find(({ section }) => section.id === id);
      if (now) bench.player.seek(now.was.at);
      navigator.vibrate?.(4);
    },
    end(finished) {
      const now = shotsOf(finished ? order : start).find(({ section }) => section.id === id);
      piece?.land(view.toX(now?.was.at ?? 0), bands.names, hooks.onDone);
      if (finished && index !== first && now) bench.commit("Move a shot", make, now.was.at);
      else bench.preview(null);
    },
  };
}

/** The place among the others whose middle the pointer has passed. */
function placeFor(edit: Edit, id: string, frame: number): number {
  const shots = shotsOf(edit);
  const own = shots.findIndex(({ section }) => section.id === id);
  let place = own;
  for (let next = own + 1; next < shots.length; next++) {
    const { at, frames } = (shots[next] as (typeof shots)[number]).was;
    if (frame > at + frames / 2) place = next;
  }
  for (let next = own - 1; next >= 0; next--) {
    const { at, frames } = (shots[next] as (typeof shots)[number]).was;
    if (frame < at + frames / 2) place = next;
  }
  return place;
}

/** The shot in the hand: a photograph of its part of the strip. */
class Piece {
  private readonly element = document.createElement("canvas");
  private readonly grab: { x: number; y: number };
  private last: { x: number; time: number };
  private lean = 0;
  private place = { x: 0, y: 0 };

  constructor({ root, canvas, bands }: StripSurface, left: number, right: number, from: StripPoint) {
    const ratio = canvas.width / Math.max(1, root.clientWidth);
    const width = Math.min(WIDEST, Math.max(28, right - left));
    // Of a long shot, the part he took hold of.
    const start = Math.max(0, Math.min(Math.max(left, from.x - width / 2), right - width));
    this.element.className = "cut-lifted";
    this.element.width = Math.round(width * ratio);
    this.element.height = Math.round(bands.pictures * ratio);
    this.element.style.width = `${width}px`;
    this.element.style.height = `${bands.pictures}px`;
    const { width: w, height: h } = this.element;
    this.element.getContext("2d")?.drawImage(canvas, start * ratio, bands.names * ratio, w, h, 0, 0, w, h);
    this.grab = { x: from.x - start, y: from.y - bands.names };
    this.last = { x: from.x, time: performance.now() };
    root.parentElement?.append(this.element);
    // Its box starts where the strip does.
    this.element.style.left = `${root.offsetLeft}px`;
    this.element.style.top = `${root.offsetTop}px`;
    this.element.style.transform = `translate(${start}px, ${bands.names}px)`;
    requestAnimationFrame(() => this.carry(from));
  }

  carry({ x, y }: { x: number; y: number }): void {
    const now = performance.now();
    const speed = (x - this.last.x) / Math.max(8, now - this.last.time);
    this.last = { x, time: now };
    const wanted = prefersReducedMotion() ? 0 : Math.min(MOST_LEAN, Math.max(-MOST_LEAN, speed * 1000 * LEAN * 0.1));
    this.lean += (wanted - this.lean) * 0.3;
    this.place = { x: x - this.grab.x, y: y - this.grab.y - 6 };
    this.element.dataset.held = "";
    this.element.style.transform = `translate(${this.place.x}px, ${this.place.y}px) rotate(${this.lean.toFixed(2)}deg) scale(1.05)`;
  }

  land(x: number, y: number, onDone: () => void): void {
    const finish = () => {
      this.element.remove();
      onDone();
    };
    if (prefersReducedMotion() || typeof this.element.animate !== "function") {
      finish();
      return;
    }
    const from = this.element.style.transform;
    const { duration, easing } = cssSprings.settle;
    const flight = this.element.animate([{ transform: from }, { transform: `translate(${x}px, ${y}px)` }], { duration, easing, fill: "forwards" });
    flight.finished.then(finish, finish);
  }
}
