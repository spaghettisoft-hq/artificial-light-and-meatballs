import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { fly, type Rect, stopFlight, visualRect } from "./flip";
import { prefersReducedMotion } from "./reduced";
import { type Axis, type Offset, plan, reorder, targetIndex } from "./sortable-layout";

export type SortableOptions = {
  ids: readonly string[];
  /** "grid" expects cards of one size. Lists may mix sizes. */
  axis: Axis;
  /** Must update the order before it returns. The local store does. The index counts the cards that stay. */
  onMove: (id: string, toIndex: number) => void;
  /** Cards that travel together with this one, itself included. They land side by side. */
  group?: (id: string) => readonly string[];
  /** Needed with `group`. Takes the cards in their order. */
  onMoveGroup?: (ids: readonly string[], toIndex: number) => void;
  /** What a screen reader hears, such as "Scene 3". */
  name: (id: string) => string;
  /** A finger that held a card and let go without moving it. */
  onHold?: (id: string) => void;
  disabled?: boolean;
};

export type SortableItemProps = {
  ref: (element: HTMLElement | null) => () => void;
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  tabIndex: 0;
  "data-sortable": "";
  "aria-keyshortcuts": string;
};

const LIFT_AFTER_PX = 4;
const LONG_PRESS_MS = 220;
const MAX_TILT = 5;
const EDGE = 72;
/** How far each card under the top one peeks out. */
const PEEK = 7;
const PEEKS = 3;

/** Anything here keeps its own pointer behavior, unless it is inside a drag handle. */
const CONTROLS = "input, textarea, button, a, select, [contenteditable], [data-no-drag]";

type Drag = {
  id: string;
  element: HTMLElement;
  pointerId: number;
  origin: { x: number; y: number };
  pointer: { x: number; y: number };
  order: string[];
  slots: Rect[];
  scroller: HTMLElement | null;
  scrollStart: { x: number; y: number };
  from: number;
  /** Every card in the hand, by index and in order. One, unless several are chosen. */
  group: number[];
  /** Where the others in the hand are. They trail the card he holds. */
  trail: Map<number, Offset>;
  to: number;
  tilt: number;
  scale: number;
  /** Lifted by a finger that has not moved yet. */
  held: boolean;
  lastX: number;
  lastTime: number;
  frame: number;
};

/**
 * Drag to reorder, with weight. The card lifts, leans with its speed, and its neighbors make room
 * before it lands. Option and an arrow key does the same from the keyboard. During a drag it
 * writes transforms straight to the elements, so React renders once, on the drop.
 */
export function useSortable(options: SortableOptions): { item: (id: string) => SortableItemProps } {
  const engine = useRef<Engine | null>(null);
  engine.current ??= new Engine(options);
  const current = engine.current;
  current.options = options;
  useEffect(() => () => current.cancel(), [current]);
  return current;
}

class Engine {
  options: SortableOptions;
  private readonly elements = new Map<string, HTMLElement>();
  private readonly props = new Map<string, SortableItemProps>();
  private drag: Drag | null = null;
  private stopWaiting: (() => void) | null = null;

  constructor(options: SortableOptions) {
    this.options = options;
  }

  item = (id: string): SortableItemProps => {
    const known = this.props.get(id);
    if (known) return known;
    const props: SortableItemProps = {
      ref: (element) => {
        if (element) this.elements.set(id, element);
        return () => {
          this.elements.delete(id);
        };
      },
      onPointerDown: (event) => this.press(id, event),
      onKeyDown: (event) => this.key(id, event),
      tabIndex: 0,
      "data-sortable": "",
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight",
    };
    this.props.set(id, props);
    return props;
  };

  cancel(): void {
    this.stopWaiting?.();
    if (this.drag) this.finish(false);
  }

  private press(id: string, event: React.PointerEvent<HTMLElement>): void {
    if (this.options.disabled || event.button !== 0 || this.drag) return;
    const target = event.target instanceof Element ? event.target : null;
    const control = target?.closest(CONTROLS);
    if (control && event.currentTarget.contains(control) && !target?.closest("[data-drag-handle]")) return;

    const start = { x: event.clientX, y: event.clientY };
    const { pointerId, pointerType } = event;
    let latest = start;
    const begin = () => {
      this.stopWaiting?.();
      this.lift(id, pointerId, start, latest, pointerType !== "mouse");
    };
    const timer = pointerType === "mouse" ? 0 : window.setTimeout(begin, LONG_PRESS_MS);
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      latest = { x: next.clientX, y: next.clientY };
      const distance = Math.hypot(latest.x - start.x, latest.y - start.y);
      if (pointerType === "mouse" && distance > LIFT_AFTER_PX) begin();
      else if (pointerType !== "mouse" && distance > LIFT_AFTER_PX * 2) this.stopWaiting?.();
    };
    const stop = () => this.stopWaiting?.();
    this.stopWaiting = () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      this.stopWaiting = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  private lift(id: string, pointerId: number, origin: Drag["origin"], pointer: Drag["pointer"], held: boolean): void {
    const element = this.elements.get(id);
    const order = this.options.ids.filter((each) => this.elements.has(each));
    const from = order.indexOf(id);
    if (!element || from < 0) return;
    const slots = order.map((each) => {
      const card = this.elements.get(each);
      if (card) stopFlight(card);
      return card ? visualRect(card) : { left: 0, top: 0, width: 0, height: 0 };
    });
    const scroller = scrollParent(element);
    const group = this.groupOf(id).flatMap((each) => (order.includes(each) ? [order.indexOf(each)] : []));
    this.drag = {
      id,
      element,
      pointerId,
      origin,
      pointer,
      order,
      slots,
      scroller,
      scrollStart: { x: scroller?.scrollLeft ?? 0, y: scroller?.scrollTop ?? 0 },
      from,
      group,
      trail: new Map(group.filter((each) => each !== from).map((each) => [each, { x: 0, y: 0 }])),
      to: targetIndex(slots, from, { x: 0, y: 0 }, this.options.axis, group),
      tilt: 0,
      scale: 1,
      held,
      lastX: pointer.x,
      lastTime: performance.now(),
      frame: requestAnimationFrame(this.tick),
    };
    for (const card of this.inHand(this.drag)) card.dataset.lifted = "";
    element.style.zIndex = "8";
    // The hand is full, so the others close up around it before it moves.
    if (group.length > 1) this.makeRoom(this.drag);
    document.documentElement.dataset.dragging = "";
    window.getSelection()?.removeAllRanges();
    window.addEventListener("pointermove", this.move);
    window.addEventListener("pointerup", this.drop);
    window.addEventListener("pointercancel", this.abort);
    window.addEventListener("keydown", this.escape, true);
    window.addEventListener("touchmove", holdScroll, { passive: false });
  }

  private readonly move = (event: PointerEvent) => {
    if (!this.drag || event.pointerId !== this.drag.pointerId) return;
    const { origin } = this.drag;
    this.drag.pointer = { x: event.clientX, y: event.clientY };
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > LIFT_AFTER_PX * 2) this.drag.held = false;
  };

  private readonly drop = () => this.finish(true);
  private readonly abort = () => this.finish(false);
  private readonly escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    // The button is still down. Its click must not open the card either.
    window.addEventListener("pointerup", swallowClick, { once: true });
    this.finish(false);
  };

  private readonly tick = (now: number) => {
    const drag = this.drag;
    if (!drag) return;
    drag.frame = requestAnimationFrame(this.tick);
    this.autoScroll(drag);

    const elapsed = Math.max(1, now - drag.lastTime);
    const speed = (drag.pointer.x - drag.lastX) / elapsed;
    drag.lastX = drag.pointer.x;
    drag.lastTime = now;
    const calm = prefersReducedMotion();
    const lean = calm ? 0 : Math.max(-MAX_TILT, Math.min(MAX_TILT, speed * 4));
    const follow = 1 - Math.exp(-elapsed / 70);
    drag.tilt += (lean - drag.tilt) * follow;
    drag.scale += ((calm ? 1 : 1.03) - drag.scale) * follow;

    const { x, y } = this.offset(drag);
    drag.element.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${drag.tilt.toFixed(3)}deg) scale(${drag.scale.toFixed(4)})`;

    this.pullTrail(drag, { x, y }, calm ? 1 : 1 - Math.exp(-elapsed / 55));

    const to = targetIndex(drag.slots, drag.from, { x, y }, this.options.axis, drag.group);
    if (to !== drag.to) {
      drag.to = to;
      this.makeRoom(drag);
    }
  };

  /** The other cards in the hand slide under the one he holds, and follow it a little late. */
  private pullTrail(drag: Drag, by: Offset, follow: number): void {
    const held = drag.slots[drag.from];
    let place = 0;
    for (const [index, at] of drag.trail) {
      const slot = drag.slots[index];
      const card = this.elements.get(drag.order[index] ?? "");
      if (!held || !slot || !card) continue;
      place += 1;
      const peek = Math.min(place, PEEKS) * PEEK;
      at.x += (held.left - slot.left + by.x + peek - at.x) * follow;
      at.y += (held.top - slot.top + by.y + peek - at.y) * follow;
      card.style.zIndex = String(7 - Math.min(place, PEEKS));
      card.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
    }
  }

  private inHand(drag: Drag): HTMLElement[] {
    return drag.group.flatMap((index) => this.elements.get(drag.order[index] ?? "") ?? []);
  }

  private groupOf(id: string): readonly string[] {
    const { group, ids } = this.options;
    const chosen = group?.(id) ?? [id];
    return chosen.includes(id) ? ids.filter((each) => chosen.includes(each)) : [id];
  }

  private commit(ids: readonly string[], to: number): void {
    const [only] = ids;
    if (ids.length > 1) this.options.onMoveGroup?.(ids, to);
    else if (only) this.options.onMove(only, to);
  }

  private offset(drag: Drag): { x: number; y: number } {
    const scrolledX = (drag.scroller?.scrollLeft ?? 0) - drag.scrollStart.x;
    const scrolledY = (drag.scroller?.scrollTop ?? 0) - drag.scrollStart.y;
    const x = drag.pointer.x - drag.origin.x + scrolledX;
    const y = drag.pointer.y - drag.origin.y + scrolledY;
    if (this.options.axis === "x") return { x, y: y * 0.12 };
    if (this.options.axis === "y") return { x: x * 0.12, y };
    return { x, y };
  }

  private makeRoom(drag: Drag): void {
    const shifts = plan(drag.slots, drag.group, drag.to, this.options.axis);
    drag.order.forEach((id, index) => {
      const card = this.elements.get(id);
      const shift = shifts[index];
      if (!card || !shift || drag.group.includes(index)) return;
      const place = shift.x === 0 && shift.y === 0 ? "" : `translate3d(${shift.x}px, ${shift.y}px, 0px)`;
      if (card.style.transform === place) return;
      card.style.transition = "transform var(--glide)";
      card.style.transform = place;
    });
  }

  private autoScroll(drag: Drag): void {
    const box = drag.scroller;
    if (!box) return;
    const { left, top, right, bottom } = box.getBoundingClientRect();
    const push = (value: number, low: number, high: number) =>
      value < low + EDGE ? -((low + EDGE - value) / 6) : value > high - EDGE ? (value - high + EDGE) / 6 : 0;
    if (this.options.axis !== "x") box.scrollTop += push(drag.pointer.y, top, bottom);
    if (this.options.axis === "x") box.scrollLeft += push(drag.pointer.x, left, right);
  }

  private finish(commit: boolean): void {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    cancelAnimationFrame(drag.frame);
    window.removeEventListener("pointermove", this.move);
    window.removeEventListener("pointerup", this.drop);
    window.removeEventListener("pointercancel", this.abort);
    window.removeEventListener("keydown", this.escape, true);
    window.removeEventListener("touchmove", holdScroll);
    delete document.documentElement.dataset.dragging;
    for (const card of this.inHand(drag)) {
      delete card.dataset.lifted;
      card.style.removeProperty("z-index");
    }
    swallowClick();

    const lead = `rotate(${drag.tilt.toFixed(3)}deg) scale(${drag.scale.toFixed(4)})`;
    const hand = drag.group.flatMap((index) => drag.order[index] ?? []);
    const next = reorder(drag.order, hand, drag.to);
    // A finger that only rested on a card is choosing it.
    const moved = commit && !drag.held && next.some((each, index) => each !== drag.order[index]);
    this.rearrange(drag.id, lead, () => {
      if (moved) this.commit(hand, drag.to);
    });
    if (moved) this.announce(drag.id, next.indexOf(drag.id));
    else if (commit && drag.held) this.options.onHold?.(drag.id);
  }

  private key(id: string, event: React.KeyboardEvent<HTMLElement>): void {
    if (!event.altKey || event.target !== event.currentTarget || this.options.disabled) return;
    const back = event.key === "ArrowUp" || event.key === "ArrowLeft";
    const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
    if (!back && !forward) return;
    event.preventDefault();
    const { ids } = this.options;
    const hand = this.groupOf(id);
    const isTogether = ids.indexOf(hand.at(-1) ?? id) - ids.indexOf(hand[0] ?? id) === hand.length - 1;
    // Scattered cards come together first. After that each press moves them all by one.
    const start = startOf(hand.map((each) => ids.indexOf(each)), ids.length);
    const to = isTogether ? start + (back ? -1 : 1) : start;
    if (!ids.includes(id) || to < 0 || to > ids.length - hand.length) return;
    this.rearrange(id, "", () => this.commit(hand, to));
    const element = this.elements.get(id);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest", inline: "nearest" });
    this.announce(id, reorder(ids, hand, to).indexOf(id));
  }

  /** Reads where every card looks to be, lets the order change, then plays each card home. */
  private rearrange(id: string, lead: string, change: () => void): void {
    const before = new Map<string, Rect>();
    for (const [each, card] of this.elements) {
      // A leaning card reports a larger box, so read the dragged one without its lean.
      if (each === id) card.style.transform = card.style.transform.replace(/ rotate.*$/, "");
      before.set(each, visualRect(card));
    }
    flushSync(change);
    for (const card of this.elements.values()) {
      card.style.transition = "";
      card.style.transform = "";
    }
    for (const [each, card] of this.elements) {
      const rect = before.get(each);
      if (!rect) continue;
      if (each !== id) {
        fly(card, rect, { spring: "glide" });
        continue;
      }
      card.style.zIndex = "4";
      const land = () => card.style.removeProperty("z-index");
      const flight = fly(card, rect, { spring: "settle", lead });
      if (flight) flight.finished.then(land, land);
      else land();
    }
  }

  private announce(id: string, index: number): void {
    announce(`${this.options.name(id)}, ${index + 1} of ${this.options.ids.length}`);
  }
}

/** How many of the cards that stay come before the first one in the hand. */
function startOf(group: readonly number[], count: number): number {
  return Math.min(group[0] ?? 0, count - group.length);
}

function holdScroll(event: TouchEvent): void {
  event.preventDefault();
}

/** The click that ends a drag must not open the card. */
function swallowClick(): void {
  const stop = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (/(auto|scroll)/.test(overflowX + overflowY)) return node;
  }
  return null;
}

/** Speaks a short message to screen readers. */
export function announce(message: string): void {
  let region = document.getElementById("alm-announcer");
  if (!region) {
    region = document.createElement("div");
    region.id = "alm-announcer";
    region.className = "sr-only";
    region.setAttribute("role", "status");
    document.body.append(region);
  }
  region.textContent = message;
}
