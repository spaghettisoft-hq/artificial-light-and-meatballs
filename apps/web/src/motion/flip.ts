import { prefersReducedMotion } from "./reduced";
import { cssSprings, type SpringName } from "./springs";

export type Rect = { left: number; top: number; width: number; height: number };

const running = new WeakMap<Element, Animation>();

/** Where an element looks like it is, including any animation in flight. */
export function visualRect(element: Element): Rect {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
}

/** Where an element rests, whatever is animating it or anything around it. */
export function layoutRect(element: HTMLElement): Rect {
  let left = 0;
  let top = 0;
  for (let box: Element | null = element; box instanceof HTMLElement; box = box.offsetParent) {
    left += box.offsetLeft;
    top += box.offsetTop;
  }
  for (let box = element.parentElement; box; box = box.parentElement) {
    left -= box.scrollLeft;
    top -= box.scrollTop;
  }
  return { left, top, width: element.offsetWidth, height: element.offsetHeight };
}

/** Stops a flight, so the next measurement is of the layout and not of the animation. */
export function stopFlight(element: Element): void {
  running.get(element)?.cancel();
  running.delete(element);
}

export type FlightOptions = {
  spring?: SpringName;
  /** Extra transform at the start, such as the tilt of a dropped card. */
  lead?: string;
  /** Match size as well as position. Off for text, which would stretch. */
  scale?: boolean;
  /**
   * Width over height of the picture inside. The two boxes may have black around it, so this lines
   * up the pictures and never stretches them.
   */
  picture?: number;
  /** The part of the element that has to start exactly there, such as the picture above its controls. */
  inside?: HTMLElement | null;
};

/** The box a picture fills when all of it has to show. */
function fitted({ left, top, width, height }: Rect, ratio: number): Rect {
  const fit = Math.min(width, height * ratio);
  return { left: left + (width - fit) / 2, top: top + (height - fit / ratio) / 2, width: fit, height: fit / ratio };
}

/**
 * Plays an element from where it was to where it is now. It only touches transform, so it runs
 * off the main thread. Calling it again halfway starts from the picture on screen.
 */
export function fly(element: HTMLElement, from: Rect, options: FlightOptions = {}): Animation | null {
  const { spring = "glide", lead = "", scale = false, picture, inside } = options;
  stopFlight(element);
  const box = visualRect(element);
  const to = inside ? visualRect(inside) : picture ? fitted(box, picture) : box;
  if (picture) from = fitted(from, picture);
  const x = from.left - to.left;
  const y = from.top - to.top;
  const sx = scale && to.width > 0 ? from.width / to.width : 1;
  const sy = scale && to.height > 0 ? from.height / to.height : 1;
  const still = Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002 && lead === "";
  if (still || typeof element.animate !== "function") return null;

  if (prefersReducedMotion()) return element.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 120 });

  const { duration, easing } = cssSprings[spring];
  const start = `translate3d(${x}px, ${y}px, 0) scale(${sx}, ${sy}) ${lead}`;
  const origin = scale ? `${to.left - box.left}px ${to.top - box.top}px` : "50% 50%";
  const flight = element.animate(
    [
      { transform: start, transformOrigin: origin },
      { transform: "none", transformOrigin: origin },
    ],
    { duration, easing },
  );
  running.set(element, flight);
  flight.finished.then(
    () => running.delete(element),
    () => undefined,
  );
  return flight;
}
