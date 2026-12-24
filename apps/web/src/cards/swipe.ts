import { type PointerEvent, type RefObject, useRef, useState } from "react";

export type Way = "up" | "side" | "down";
/** As far as a thumb goes when it means it. */
const FAR_PX = 84;
/** A flick is shorter and faster, in pixels a millisecond. */
const FLICK = 0.55;
const FLICK_PX = 30;
/** Less than this is a press. */
const LEAST_PX = 8;

export type Swipe = { way: Way; /** From 0 to 1. At 1 it happens when he lets go. */ far: number };

/** A finger on the words of a card pushes it: up, to a side, or down. The card follows the finger until he lets go. */
export function useSwipe(card: RefObject<HTMLElement | null>, onSwipe: (way: Way) => void) {
  const finger = useRef<{ pointer: number; x: number; y: number; at: number; isMoving: boolean }>(undefined);
  const [swipe, setSwipe] = useState<Swipe>();
  const rest = () => {
    finger.current = undefined;
    setSwipe(undefined);
    card.current?.style.removeProperty("translate");
    card.current?.style.removeProperty("rotate");
  };
  const wayOf = (event: PointerEvent): Swipe & { x: number; y: number; isFlick: boolean } => {
    const { x: fromX = 0, y: fromY = 0, at = 0 } = finger.current ?? {};
    const [x, y] = [event.clientX - fromX, event.clientY - fromY];
    const isSide = Math.abs(x) > Math.abs(y);
    const long = isSide ? Math.abs(x) : Math.abs(y);
    return { way: isSide ? "side" : y < 0 ? "up" : "down", far: Math.min(1, long / FAR_PX), x: isSide ? x : 0, y: isSide ? 0 : y, isFlick: long > FLICK_PX && long / Math.max(1, event.timeStamp - at) > FLICK };
  };
  const handlers = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      // The picture is for drawing, and the microphone is held.
      if (event.pointerType !== "touch" || !event.isPrimary || (event.target as Element).closest(".card-picture, .talk-button")) return;
      finger.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, isMoving: false };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (finger.current?.pointer !== event.pointerId) return;
      const { way, far, x, y } = wayOf(event);
      if (!finger.current.isMoving) {
        if (Math.hypot(event.clientX - finger.current.x, event.clientY - finger.current.y) < LEAST_PX) return;
        finger.current.isMoving = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      if (card.current) {
        card.current.style.translate = `${x}px ${y}px`;
        card.current.style.rotate = `${x / 40}deg`;
      }
      setSwipe({ way, far });
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      if (finger.current?.pointer !== event.pointerId) return;
      const { isMoving } = finger.current;
      const { way, far, isFlick } = wayOf(event);
      // It leaves from where his finger let it go.
      if (isMoving && (far === 1 || isFlick)) onSwipe(way);
      rest();
    },
    // The page scrolls instead.
    onPointerCancel: rest,
  };
  return { swipe, handlers };
}
