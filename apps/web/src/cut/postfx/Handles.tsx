import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { BareButton } from "../../ui/Button";

type Spot = readonly [x: number, y: number];
type HandlesProps = {
  /** Shares of the picture, right and down. */
  spots: readonly Spot[];
  names: readonly string[];
  /** The outline that they draw together. */
  outline: readonly Spot[];
  /** Nothing is settled here yet, so the outline is only a guess. */
  isGuess?: boolean;
  onMove: (index: number, spot: [number, number]) => void;
};

const STEP = 0.004;
const KEYS: Readonly<Record<string, Spot>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const within = (value: number): number => Math.min(1, Math.max(0, value));

/** Corners on the picture that he drags, or moves with the arrow keys. */
export function Handles({ spots, names, outline, isGuess = false, onMove }: HandlesProps) {
  const box = useRef<HTMLDivElement>(null);
  const drag = (index: number) => (event: PointerEvent<HTMLElement>) => {
    // The line between before and after stays where it is.
    event.stopPropagation();
    if (event.type === "pointerdown") return event.currentTarget.setPointerCapture(event.pointerId);
    const place = box.current?.getBoundingClientRect();
    if (!place?.width || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    onMove(index, [within((event.clientX - place.left) / place.width), within((event.clientY - place.top) / place.height)]);
  };
  const nudge = (index: number, [x, y]: Spot) => (event: KeyboardEvent) => {
    const by = KEYS[event.key];
    if (!by) return;
    event.preventDefault();
    event.stopPropagation();
    const far = event.shiftKey ? STEP * 8 : STEP;
    onMove(index, [within(x + by[0] * far), within(y + by[1] * far)]);
  };
  return (
    <div className="fx-handles" ref={box} data-guess={isGuess ? "" : undefined}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon points={outline.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")} />
      </svg>
      {spots.map((spot, index) => (
        <BareButton
          key={names[index]}
          type="button"
          aria-label={names[index]}
          data-tip={names[index]}
          style={{ left: `${spot[0] * 100}%`, top: `${spot[1] * 100}%` }}
          onPointerDown={drag(index)}
          onPointerMove={drag(index)}
          onKeyDown={nudge(index, spot)}
        />
      ))}
    </div>
  );
}
