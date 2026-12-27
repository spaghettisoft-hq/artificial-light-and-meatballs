import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { artName } from "../../../../../engines/postfx/steps.ts";
import type { DataOf } from "../../protocol";
import { Slider } from "../../ui";
import { type Draft, settingOf, stackOf } from "./fix";
import { useFrames } from "./frames";
import { drawPreview, type Picture } from "./one-frame";

type PreviewProps = {
  asset: DataOf<"asset">;
  /** The take that a part comes from, and the picture that goes onto something. */
  other: DataOf<"asset"> | undefined;
  art: DataOf<"asset"> | undefined;
  draft: Draft;
  frame: number;
  fps: number;
  /** What he can take hold of on the picture. */
  children?: ReactNode;
};

/** One frame, before on the right of a line and after on its left. The line goes where he drags it, and the picture follows every knob. */
export function Preview({ asset, other, art, draft, frame, fps, children }: PreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [line, setLine] = useState(50);
  const [seen, setSeen] = useState<{ before: Picture; after: Picture }>();
  const [trouble, setTrouble] = useState<string>();
  const [clip, over, onto] = [useFrames(asset, fps), useFrames(other, other?.fps ?? fps), useFrames(art, 1)];

  useEffect(() => {
    if (!clip) return undefined;
    let isOver = false;
    const draw = async (): Promise<void> => {
      const before = await clip.at(frame);
      const pictures = new Map([["clip", before]]);
      const another = await over?.at(frame, before);
      if (another) pictures.set("other", another);
      const artId = settingOf(draft, "logoRepair")?.assetId;
      const picture = artId && (await onto?.at(0));
      if (picture) pictures.set(artName(artId), picture);
      if (isOver) return;
      const { nodes, output } = stackOf(draft, "clip", { id: "", number: 1 });
      const after = await drawPreview({ stack: { nodes, output }, pictures, frame, fps, range: draft.range });
      if (isOver) return;
      setSeen({ before, after });
      setTrouble(undefined);
    };
    // A slider on the move asks many times. Only where it rests, or pauses, is worth drawing.
    const timer = setTimeout(() => void draw().catch((error: unknown) => !isOver && setTrouble(error instanceof Error ? error.message : String(error))), 30);
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [clip, over, onto, draft, frame, fps]);

  useEffect(() => {
    const drawing = canvas.current?.getContext("2d");
    if (!canvas.current || !drawing || !seen) return;
    const { before, after } = seen;
    canvas.current.width = before.width;
    canvas.current.height = before.height;
    const split = Math.round((before.width * line) / 100);
    const put = ({ width, height, data }: Picture, from: number, to: number): void => {
      if (to > from) drawing.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0, from, 0, to - from, height);
    };
    put(after, 0, split);
    put(before, split, before.width);
  }, [seen, line]);

  const drag = (event: PointerEvent<HTMLElement>): void => {
    if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
    else if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width > 0) setLine(Math.round(Math.min(100, Math.max(0, ((event.clientX - left) / width) * 100))));
  };
  return (
    <figure className="fx-preview">
      <div className="fx-stage" style={{ aspectRatio: `${asset.width ?? 16} / ${asset.height ?? 9}` }} onPointerDown={drag} onPointerMove={drag}>
        <canvas ref={canvas} aria-label={`Frame ${frame + 1}, with effects on the left of the line and without them on its right`} role="img" />
        <span className="fx-line" style={{ left: `${line}%` }} aria-hidden="true" />
        {children}
      </div>
      <figcaption>
        <span aria-hidden="true">After</span>
        <Slider label="Before and after" value={line} format={(value) => `${value}% of it with effects`} onChange={setLine} />
        <span aria-hidden="true">Before</span>
      </figcaption>
      {draft.range && (frame < draft.range[0] || frame >= draft.range[1]) && <p className="fx-hint" role="status">This frame gets no effects.</p>}
      {trouble && <p className="fx-hint" role="status">{trouble} The effects still go on the clip.</p>}
    </figure>
  );
}
