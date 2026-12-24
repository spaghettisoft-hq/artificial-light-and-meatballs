import { type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { MARGIN, type Piece, type Place } from "../player/cards/design";
import { type Crop, readTones, spread } from "../player/cards/tones";
import { veilCard } from "../player/cards/veil";
import { type Box, type Corner, frameOf, type Guide, keepIn, linesFor, type Places, resize, snap, toPlace } from "./places";
import { drawingIn, type Measured, measureAll, pieceIn, placesOf, show, unitOf } from "./pieces";
import type { Version } from "./version";

const DRAG_FROM = 4;
/** Screen pixels within which a line pulls. */
const REACH = 7;
const LEAST = { text: 7, logo: 5 };

export type Hands = {
  guides: readonly Guide[];
  isHolding: boolean;
  move: (event: ReactPointerEvent, piece: Piece) => void;
  stretch: (event: ReactPointerEvent, piece: Piece, corner: Corner) => void;
  pull: (event: ReactPointerEvent) => void;
  nudge: (piece: Piece, dx: number, dy: number) => void;
};

type HandsProps = {
  host: RefObject<HTMLElement | null>;
  version: Version;
  /** One piece went somewhere. `lifted` is where all of them were, for a layout that nobody had touched. */
  onPlace: (piece: Piece, place: Place, lifted: Places) => void;
  onCrop: (crop: Crop) => void;
  /** Runs while something moves, for whatever has to follow it. */
  onFollow: () => void;
};

/** Moving, resizing and cropping with a mouse, a finger or a pen. */
export function useHands({ host, version, onPlace, onCrop, onFollow }: HandsProps): Hands {
  const [guides, setGuides] = useState<readonly Guide[]>([]);
  const [isHolding, setHolding] = useState(false);
  const latest = useRef({ version, onPlace, onCrop, onFollow });
  useEffect(() => {
    latest.current = { version, onPlace, onCrop, onFollow };
  });

  /** Follows one pointer until it lets go. `begin` runs once it is a drag and not a press. */
  const follow = useCallback((down: ReactPointerEvent, begin: () => { step: (event: PointerEvent) => void; end: (isDone: boolean) => void } | null) => {
    if (down.button !== 0 || !down.isPrimary) return;
    let hands: ReturnType<typeof begin> | undefined;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== down.pointerId) return;
      if (hands === undefined && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < DRAG_FROM) return;
      if (hands === undefined) {
        hands = begin();
        if (hands) setHolding(true);
      }
      hands?.step(event);
      if (hands) latest.current.onFollow();
    };
    const stop = (event: PointerEvent) => {
      if (event.pointerId !== down.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      if (!hands) return;
      swallowClick();
      hands.end(event.type === "pointerup");
      setHolding(false);
      setGuides([]);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }, []);

  /** Lifts everything out of the layout, so the others stay put while one moves. */
  const lift = useCallback((piece: Piece) => {
    const drawing = drawingIn(host.current);
    const node = drawing && pieceIn(drawing, piece);
    if (!drawing || !node) return null;
    const { version: now } = latest.current;
    const before = placesOf(drawing, now);
    show(drawing, before);
    const all = measureAll(drawing);
    const box = all.get(piece);
    if (!box) return null;
    all.delete(piece);
    const frame = frameOf(now);
    let place = toPlace(box, frame, box.size);
    const put = (next: Box, size: number | undefined) => {
      place = toPlace(next, frame, size);
      show(drawing, { [piece]: place });
      veilCard(drawing);
    };
    const drop = () => latest.current.onPlace(piece, place, before);
    const back = () => {
      show(drawing, before);
      veilCard(drawing);
    };
    return { drawing, node, box, frame, put, drop, back, others: [...all.values()] };
  }, [host]);

  const move = useCallback(
    (down: ReactPointerEvent, piece: Piece) =>
      follow(down, () => {
        const held = lift(piece);
        if (!held) return null;
        const { drawing, node, box, frame, others } = held;
        // A drag that starts on letters would select them.
        getSelection()?.removeAllRanges();
        const isText = node.isContentEditable;
        if (isText) node.contentEditable = "false";
        const lines = linesFor(others, frame);
        const unit = unitOf(drawing);
        return {
          step: (event) => {
            const wanted = keepIn({ ...box, x: box.x + (event.clientX - down.clientX) / unit, y: box.y + (event.clientY - down.clientY) / unit }, frame);
            // Command lets go of the lines.
            const { box: next, guides: near } = event.metaKey || event.ctrlKey ? { box: wanted, guides: [] } : snap(wanted, lines, REACH / unit);
            held.put(next, box.size);
            setGuides(near);
          },
          end: (isDone) => {
            if (isText) node.contentEditable = "plaintext-only";
            if (isDone) held.drop();
            else held.back();
          },
        };
      }),
    [follow, lift],
  );

  const stretch = useCallback(
    (down: ReactPointerEvent, piece: Piece, corner: Corner) =>
      follow(down, () => {
        const held = lift(piece);
        if (!held) return null;
        const { box, frame, drawing } = held;
        const unit = unitOf(drawing);
        const limits = { least: piece === "logo" ? LEAST.logo : Math.min(LEAST.text, box.w), most: mostFor(box, frame) };
        return {
          step: (event) => {
            const { box: next, times } = resize(box, corner, (event.clientX - down.clientX) / unit, (event.clientY - down.clientY) / unit, limits);
            held.put(next, box.size === undefined ? undefined : box.size * times);
          },
          end: (isDone) => (isDone ? held.drop() : held.back()),
        };
      }),
    [follow, lift],
  );

  const pull = useCallback(
    (down: ReactPointerEvent) =>
      follow(down, () => {
        const drawing = drawingIn(host.current);
        const picture = drawing?.querySelector<HTMLElement>(".alm-design-picture");
        const { crop, picture: chosen } = latest.current.version;
        const ratio = readTones(chosen?.tones)?.ratio;
        if (!drawing || !picture || !ratio) return null;
        const { width, height } = picture.getBoundingClientRect();
        const times = spread(ratio, width / height, crop.zoom);
        let next = crop;
        // Pulling right shows more of the left side.
        const along = (at: number, by: number, size: number, larger: number): number => (larger > 1.002 ? Math.min(100, Math.max(0, at - (by / (size * (larger - 1))) * 100)) : at);
        const put = ({ x, y }: Crop) => {
          picture.style.setProperty("--cx", String(x));
          picture.style.setProperty("--cy", String(y));
          veilCard(drawing);
        };
        return {
          step: (event) => {
            next = { ...crop, x: along(crop.x, event.clientX - down.clientX, width, times.x), y: along(crop.y, event.clientY - down.clientY, height, times.y) };
            put(next);
          },
          end: (isDone) => (isDone ? latest.current.onCrop(next) : put(crop)),
        };
      }),
    [follow, host],
  );

  const nudge = useCallback(
    (piece: Piece, dx: number, dy: number) => {
      const held = lift(piece);
      if (!held) return;
      held.put(keepIn({ ...held.box, x: held.box.x + dx, y: held.box.y + dy }, held.frame), held.box.size);
      held.drop();
      latest.current.onFollow();
    },
    [lift],
  );

  return { guides, isHolding, move, stretch, pull, nudge };
}


/** As wide as the room between the margins, and no taller than it. */
const mostFor = ({ w, h }: Measured, frame: { w: number; h: number }): number => Math.min(frame.w - 2 * MARGIN, ((frame.h - 2 * MARGIN) / h) * w);

/** The click that ends a drag is not a press on what is under it. */
function swallowClick(): void {
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
}

