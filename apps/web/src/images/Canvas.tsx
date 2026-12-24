import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type Piece, type Place, TEXTS, type TextSlot } from "../player/cards/design";
import type { Crop } from "../player/cards/tones";
import { isTyping } from "../ui";
import { useCommands } from "../shell/commands";
import { Artwork } from "./Artwork";
import { type Corner, frameOf, type Places } from "./places";
import { drawingIn, measurePiece, pieceAt, pieceIn } from "./pieces";
import { NAMES } from "./names";
import { useHands } from "./use-hands";
import type { Version } from "./version";

export type Selected = Piece | "picture" | null;

const HINTS: Record<TextSlot, string> = { title: "Headline", line: "A second line", fine: "Small print" };
const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];
/** One press of an arrow key, in hundredths of the short side. */
const STEP = 0.5;

type CanvasProps = {
  version: Version;
  /** A picture that the studio doesn't have yet. */
  pictureUrl?: string | undefined;
  selected: Selected;
  /** An empty line he asked for, waiting for its words. */
  adding: TextSlot | null;
  onSelect: (selected: Selected) => void;
  asked: string;
  onWords: (slot: string, words: string, base: string) => void;
  onLeave: () => void;
  onPlace: (piece: Piece, place: Place, lifted: Places) => void;
  onCrop: (crop: Crop) => void;
  onRemove: (piece: Piece) => void;
};

/** The picture itself, to type on, pull about and crop. What is here is what ends up in the file. */
export function Canvas({ version, pictureUrl, selected, adding, asked, onSelect, onWords, onLeave, onPlace, onCrop, onRemove }: CanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const outline = useRef<HTMLDivElement>(null);
  const nearby = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState<Piece | null>(null);
  const piece = selected === "picture" ? null : selected;

  /** Lays the outlines around their pieces, wherever they are by now. */
  const onFollow = useCallback(() => {
    const drawing = drawingIn(host.current);
    if (!drawing) return;
    surround(outline.current, drawing, piece);
    surround(nearby.current, drawing, near === piece ? null : near);
  }, [piece, near]);
  useLayoutEffect(onFollow);
  // Letters change size once their typeface arrives, and the whole picture does with the window.
  useLayoutEffect(() => {
    if (!host.current || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(onFollow);
    observer.observe(host.current);
    document.fonts?.addEventListener("loadingdone", onFollow);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", onFollow);
    };
  }, [onFollow]);

  const hands = useHands({ host, version, onPlace, onCrop, onFollow });
  useLayoutEffect(() => {
    if (adding) host.current?.querySelector<HTMLElement>(`[data-slot="${adding}"]`)?.focus({ preventScroll: true });
  }, [adding]);

  const arrows = (["left", "right", "up", "down"] as const).map((way) => ({
    id: `piece-${way}`,
    title: `Move it ${way}`,
    group: "Picture",
    keys: [`arrow${way}`, `shift+arrow${way}`],
    keyOnly: true,
    run: (event?: KeyboardEvent) => {
      const by = STEP * (event?.shiftKey ? 8 : 1);
      if (piece) hands.nudge(piece, way === "left" ? -by : way === "right" ? by : 0, way === "up" ? -by : way === "down" ? by : 0);
    },
  }));
  useCommands(
    piece
      ? [
          ...arrows,
          { id: "piece-type", title: "Type on it", group: "Picture", keys: "enter", run: () => focusEnd(host.current, piece) },
          { id: "piece-remove", title: `Take the ${NAMES[piece]} off`, group: "Picture", keys: ["backspace", "delete"], run: () => onRemove(piece) },
        ]
      : [],
  );

  const frame = frameOf(version);
  const hints = Object.fromEntries(TEXTS.flatMap((slot) => (slot === "title" || slot === adding || version.words[slot] ? [[slot, HINTS[slot]]] : [])));
  return (
    <div
      ref={host}
      className="canvas"
      data-holding={hands.isHolding ? "" : undefined}
      data-crops={version.picture ? "" : undefined}
      onPointerOver={(event) => event.pointerType === "mouse" && event.buttons === 0 && setNear(pieceAt(event.target))}
      onPointerLeave={() => setNear(null)}
      onPointerDown={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-corner]")) return;
        const found = pieceAt(event.target);
        const isInPicture = event.target instanceof Element && event.target.closest("[data-part=picture]") !== null;
        if (!found && isTyping(document.activeElement) && document.activeElement instanceof HTMLElement) document.activeElement.blur();
        onSelect(found ?? (isInPicture ? "picture" : null));
        // Where he is typing, a pull selects letters.
        const isInCaret = event.target instanceof Element && event.target.closest("[data-slot]") === document.activeElement;
        if (found && !isInCaret) hands.move(event, found);
        else if (!found && isInPicture) hands.pull(event);
      }}
    >
      <Artwork
        version={version}
        pictureUrl={pictureUrl}
        hints={hints}
        asked={asked}
        onWords={(slot, words, base) => {
          onWords(slot, words, base);
          onFollow();
        }}
        onLeave={onLeave}
      />
      {hands.guides.map(({ axis, at }) => (
        <span key={axis} className="canvas-guide" data-axis={axis} style={axis === "x" ? { left: `${(at / frame.w) * 100}%` } : { top: `${(at / frame.h) * 100}%` }} />
      ))}
      <div className="canvas-outline is-near" ref={nearby} hidden />
      <div className="canvas-outline" ref={outline} hidden>
        {piece &&
          CORNERS.map((corner) => (
            <span
              key={corner}
              data-corner={corner}
              onPointerDown={(event) => {
                // The caret stays where it is.
                event.preventDefault();
                hands.stretch(event, piece, corner);
              }}
            />
          ))}
      </div>
    </div>
  );
}

function surround(line: HTMLElement | null, drawing: HTMLElement, piece: Piece | null): void {
  const node = piece && pieceIn(drawing, piece);
  if (!line) return;
  line.hidden = !node;
  if (!node) return;
  const { x, y, w, h } = measurePiece(drawing, node);
  Object.assign(line.style, { left: `${x}cqmin`, top: `${y}cqmin`, width: `${w}cqmin`, height: `${h}cqmin` });
}

function focusEnd(host: HTMLElement | null, piece: Piece): void {
  const words = host?.querySelector<HTMLElement>(`[data-slot="${piece}"]`);
  if (!words) return;
  words.focus({ preventScroll: true });
  const selection = getSelection();
  selection?.selectAllChildren(words);
  selection?.collapseToEnd();
}
