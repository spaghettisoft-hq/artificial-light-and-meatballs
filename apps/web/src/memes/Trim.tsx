import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { mediaUrl, stripFrame } from "../media";
import type { FilmPlayer } from "../player";
import { useFrame } from "../player";
import type { EntityOf } from "../protocol";
import { formatTimecode } from "../ui";
import { BareButton } from "../ui/Button";
import type { Picture } from "./meme";
import type { Moment } from "./moments";

type TrimProps = {
  asset: EntityOf<"asset">;
  picture: Picture;
  /** The clip's length in frames of the cut. */
  total: number;
  fps: number;
  moments: readonly Moment[];
  player: FilmPlayer;
  /** Where the clip starts in the meme, after any words that open it. */
  offset: number;
  /** `at` is the frame of the clip to look at meanwhile. */
  onTrim: (span: { in: number; frames: number }, at: number, done: boolean) => void;
};

type Part = "in" | "out" | "all";
const HEIGHT = 48;

/** The whole clip, with the part that plays lit. Pull an edge, or the middle, or press a mark where something happens. */
export function Trim({ asset, picture, total, fps, moments, player, offset, onTrim }: TrimProps) {
  const track = useRef<HTMLDivElement>(null);
  const cells = useCells(track, picture.ratio);
  const least = Math.min(total, Math.round(fps / 2));
  const end = picture.in + picture.frames;

  const spanFor = (part: Part, by: number): { in: number; frames: number } => {
    if (part === "all") return { in: limit(picture.in + by, 0, total - picture.frames), frames: picture.frames };
    if (part === "in") {
      const start = limit(picture.in + by, 0, end - least);
      return { in: start, frames: end - start };
    }
    return { in: picture.in, frames: limit(picture.frames + by, least, total - picture.in) };
  };
  const send = (part: Part, by: number, done: boolean) => {
    const span = spanFor(part, by);
    onTrim(span, part === "out" ? span.in + span.frames - 1 : span.in, done);
  };

  const pull = (part: Part) => (down: React.PointerEvent) => {
    if (down.button !== 0 || !track.current) return;
    down.preventDefault();
    down.stopPropagation();
    if (down.currentTarget instanceof HTMLElement) down.currentTarget.focus({ preventScroll: true });
    const { width } = track.current.getBoundingClientRect();
    let by = 0;
    const move = (event: PointerEvent) => {
      by = Math.round(((event.clientX - down.clientX) / width) * total);
      send(part, by, false);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      if (by !== 0) send(part, by, true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const handle = (part: "in" | "out", value: number, label: string) => (
    <div
      role="slider"
      tabIndex={0}
      className="trim-handle"
      data-part={part}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={value}
      aria-valuetext={formatTimecode(value, fps)}
      onPointerDown={pull(part)}
      onKeyDown={(event) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        send(part, step * (event.shiftKey ? Math.round(fps) : 1), true);
      }}
    />
  );

  return (
    <div className="trim">
      <div
        ref={track}
        className="trim-track"
        style={{ "--in": picture.in / total, "--out": end / total }}
        onPointerDown={(event) => {
          // A press on the dark part brings the lit part there.
          const { left, width } = event.currentTarget.getBoundingClientRect();
          const at = Math.round(((event.clientX - left) / width) * total - picture.frames / 2);
          send("all", at - picture.in, true);
        }}
      >
        <div className="trim-film" aria-hidden="true">
          {asset.data.derived.strip &&
            Array.from({ length: cells }, (_, cell) => <i key={cell} style={stripFrame(asset.data, (cell + 0.5) / cells) ?? { backgroundImage: `url("${mediaUrl(asset.data.sha256)}")` }} />)}
        </div>
        <div className="trim-lit" onPointerDown={pull("all")}>
          {handle("in", picture.in, "Start")}
          {handle("out", end, "End")}
        </div>
        <Playhead player={player} offset={offset} start={picture.in} total={total} />
      </div>
      {moments.length > 1 && (
        <div className="trim-moments">
          {moments.map((moment) => (
            <BareButton
              key={moment.in}
              type="button"
              style={{ "--at": moment.peak / total }}
              aria-label={`Something happens at ${formatTimecode(moment.peak, fps)}`}
              data-tip="Something happens here"
              onClick={() => onTrim({ in: moment.in, frames: moment.frames }, moment.in, true)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** As many pictures as fit in their own shape. */
function useCells(track: RefObject<HTMLElement | null>, ratio: number): number {
  const [cells, setCells] = useState(12);
  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return undefined;
    const measure = () => setCells(Math.max(1, Math.round(element.clientWidth / (HEIGHT * ratio))));
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [track, ratio]);
  return cells;
}

function Playhead({ player, offset, start, total }: { player: FilmPlayer; offset: number; start: number; total: number }) {
  const frame = useFrame(player) - offset;
  // The words that open it are not in the clip.
  return frame < 0 ? null : <span className="trim-playhead" aria-hidden="true" style={{ "--at": (start + frame) / total }} />;
}

const limit = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));
