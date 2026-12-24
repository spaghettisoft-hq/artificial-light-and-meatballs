import { type ReactElement, useEffect, useLayoutEffect, useRef } from "react";
import { formatTimecode } from "../../ui";
import type { FilmPlayer, FramePreview } from "../player";
import type { StripHover } from "./controller";

type HoverCardProps = { player: FilmPlayer; hover: StripHover | undefined; fps: number };

/** The frame under the pointer, or how long a pause is. Never takes the pointer itself. */
export function HoverCard({ player, hover, fps }: HoverCardProps): ReactElement {
  const card = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const preview = useRef<FramePreview>(undefined);
  const scene = hover?.type === "scene" ? hover : undefined;
  const timing = hover?.type === "gap" || hover?.type === "length" ? hover : undefined;
  const words = hover?.type === "words" ? hover : undefined;
  const frame = scene?.frame;

  useEffect(() => {
    return () => {
      preview.current?.dispose();
      preview.current = undefined;
    };
  }, [player]);

  useEffect(() => {
    if (frame === undefined || !picture.current) return;
    // Made on the first hover, so a phone never pays for it.
    preview.current ??= player.preview(picture.current);
    preview.current.show(frame);
  }, [player, frame]);

  useLayoutEffect(() => {
    const element = card.current;
    const box = element?.parentElement;
    if (!element || !box || !hover) return;
    const half = element.offsetWidth / 2;
    const x = Math.min(box.clientWidth - half, Math.max(half, hover.x));
    element.style.transform = `translateX(${(x - half).toFixed(1)}px)`;
  });

  const { film } = player.getState();
  return (
    <div
      ref={card}
      className="alm-strip-hover"
      data-kind={hover?.type}
      data-snapped={(timing ?? words)?.snapped || undefined}
      data-active={timing?.active || words !== undefined || undefined}
      aria-hidden="true"
    >
      <div
        ref={picture}
        className="alm-strip-picture"
        style={{ aspectRatio: film ? `${film.width} / ${film.height}` : undefined }}
      />
      <p className="alm-strip-words">
        {scene && (
          <>
            <span>{scene.title || (scene.number ? `Scene ${scene.number}` : "")}</span>
            <span className="data">{formatTimecode(scene.frame, fps)}</span>
          </>
        )}
        {timing && <span className="data">{say(timing, fps)}</span>}
        {words && <span className="data">{words.text}</span>}
      </p>
    </div>
  );
}

type Timing = Extract<StripHover, { locked: boolean }>;

function say({ type, frames, overrun, active, snapped, locked }: Timing, fps: number): string {
  if (locked) return "This scene is approved";
  const seconds = `${(frames / fps).toFixed(2)}s`;
  if (type === "gap") return frames === 0 && !active ? "Drag to add a pause" : `${seconds} pause`;
  if (!active) return `The voice runs ${(overrun / fps).toFixed(1)}s over. Click to fit`;
  if (overrun > 0) return `${(overrun / fps).toFixed(2)}s over`;
  return snapped ? "Fits" : `${seconds} line`;
}
