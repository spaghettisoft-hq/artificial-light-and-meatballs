import { useRef, useState } from "react";
import { shapeOf, stillOf } from "../media";
import type { EntityOf } from "../protocol";
import { BareButton } from "../ui/Button";

type Spot = { x: number; y: number };

const STEP = 0.01;
const ARROWS: Record<string, Spot> = { ArrowLeft: { x: -STEP, y: 0 }, ArrowRight: { x: STEP, y: 0 }, ArrowUp: { x: 0, y: -STEP }, ArrowDown: { x: 0, y: STEP } };

/** Their picture with a ring on it. The ring follows the pointer or the arrow keys, and a press takes what is in it. */
export function ColorFinder({ asset: { data }, name, onPick }: { asset: EntityOf<"asset">; name: string; onPick: (hex: string) => void }) {
  const [spot, setSpot] = useState<Spot>({ x: 0.5, y: 0.2 });
  const [hex, setHex] = useState<string | null>(null);
  const picture = useRef<HTMLImageElement>(null);
  const pixels = useRef<ImageData | null>(null);

  const look = (next: Spot) => {
    const at = { x: Math.min(0.999, Math.max(0, next.x)), y: Math.min(0.999, Math.max(0, next.y)) };
    setSpot(at);
    if (picture.current?.complete) pixels.current ??= pixelsOf(picture.current);
    const color = pixels.current && colorAt(pixels.current, at);
    setHex(color);
    return color;
  };
  const under = (event: React.PointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>): Spot => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };

  return (
    <div className="color-finder">
      <BareButton
        type="button"
        data-autofocus=""
        aria-label={`Pick ${name}. Move with the arrow keys, and take the color with Return`}
        style={{ aspectRatio: shapeOf(data) }}
        onPointerMove={(event) => look(under(event))}
        onKeyDown={(event) => {
          const arrow = ARROWS[event.key];
          if (!arrow) return;
          event.preventDefault();
          const far = event.shiftKey ? 5 : 1;
          look({ x: spot.x + arrow.x * far, y: spot.y + arrow.y * far });
        }}
        // A press with a key has no place of its own, so it takes what is in the ring.
        onClick={(event) => {
          const color = look(event.detail === 0 ? spot : under(event));
          if (color) onPick(color);
        }}
      >
        <img ref={picture} src={stillOf(data) ?? ""} alt="" draggable={false} onLoad={() => look(spot)} />
        <i style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, ...(hex && { background: hex }) }} />
      </BareButton>
      <p role="status">
        {name} <span className="data">{hex?.slice(1).toUpperCase()}</span>
      </p>
    </div>
  );
}

/** Small enough to read at once, and large enough for a button on a coat. */
const MOST = 800;

function pixelsOf(picture: HTMLImageElement): ImageData | null {
  const scale = Math.min(1, MOST / Math.max(picture.naturalWidth, picture.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context?.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return context?.getImageData(0, 0, canvas.width, canvas.height) ?? null;
}

/** The average of a few pixels, because one alone can be grain. */
export function colorAt({ data, width, height }: Pick<ImageData, "data" | "width" | "height">, { x, y }: Spot): string {
  const [column, row] = [Math.floor(x * width), Math.floor(y * height)];
  const sum = [0, 0, 0];
  let count = 0;
  for (let down = Math.max(0, row - 1); down <= Math.min(height - 1, row + 1); down += 1) {
    for (let across = Math.max(0, column - 1); across <= Math.min(width - 1, column + 1); across += 1) {
      const start = (down * width + across) * 4;
      for (const part of [0, 1, 2]) sum[part] = (sum[part] ?? 0) + (data[start + part] ?? 0);
      count += 1;
    }
  }
  return `#${sum.map((part) => Math.round(part / count).toString(16).padStart(2, "0")).join("")}`;
}
