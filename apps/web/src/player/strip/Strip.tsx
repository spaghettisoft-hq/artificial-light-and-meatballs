import "../stage.css";
import "./strip.css";
import { type KeyboardEvent, type ReactElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sceneAt } from "../../film";
import { formatTimecode } from "../../ui";
import { BareButton } from "../../ui/Button";
import { mediaUrl, type FilmPlayer } from "../player";
import type { ResolveUrl } from "../audio/plan";
import type { GapChange, LengthChange } from "../trim";
import { usePlayerState } from "../use-player";
import { StripController, type StripHover } from "./controller";
import { HoverCard } from "./HoverCard";
import { strips } from "./known";
import type { StripTool } from "./tool";

export type StripMarker = {
  id: string;
  frame: number;
  /** Read out loud, and shown as a tooltip. */
  label: string;
  /** Not his own, such as a finding he has not looked at. It steps back. */
  quiet?: boolean;
  /** Finished, and waiting for him to look. */
  done?: boolean;
};

/** A part of the film where something is being made. */
export type StripBand = {
  id: string;
  at: number;
  frames: number;
  /** Read out loud, and shown as a tooltip. */
  label: string;
  /** How much is done, from 0 to 1. Leave it out when nobody knows. */
  fraction?: number | undefined;
  /** Waiting its turn, so nothing moves. */
  isIdle?: boolean;
};

export type StripProps = {
  player: FilmPlayer;
  /** Notes, pinned to their frames. */
  markers?: readonly StripMarker[];
  onMarker?: (marker: StripMarker) => void;
  bands?: readonly StripBand[];
  /** Scenes to mark, by id. `Compare` uses it for the ones that changed. */
  marked?: ReadonlySet<string>;
  /**
   * A pause is being dragged. Rebuild the film with the new gap every time, so picture,
   * sound and strip all move together. Save it when `done` is true.
   */
  onGap?: (change: GapChange) => void;
  /** A room's own hands on the strip, such as trimming. Keep the same one between renders. */
  tool?: StripTool | undefined;
  /** A line is being made longer to fit its voice. Works like `onGap`. */
  onLength?: (change: LengthChange) => void;
  /** Turns an asset into a URL. Give it the same one as the player. */
  resolve?: ResolveUrl;
};

export { stripOf } from "./known";

const NONE: ReadonlySet<string> = new Set();

/**
 * The whole film, to scale. Drag anywhere to scrub, drag the space between lines to add a
 * pause, and double click a scene to fill the strip with it.
 */
export function Strip(props: StripProps): ReactElement {
  const { player, markers, bands, onMarker, marked = NONE, onGap, onLength, tool, resolve = mediaUrl } = props;
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const notch = useRef<HTMLDivElement>(null);
  const pins = useRef<HTMLDivElement>(null);
  const belt = useRef<HTMLDivElement>(null);
  const controller = useRef<StripController>(undefined);
  const callbacks = useRef({ onGap, onLength });
  const [hover, setHover] = useState<StripHover>();
  const { film, range } = usePlayerState(player);

  useLayoutEffect(() => {
    callbacks.current = { onGap, onLength };
  });

  const canTrim = onGap !== undefined;
  const canFit = onLength !== undefined;
  useLayoutEffect(() => {
    if (!root.current || !canvas.current || !playhead.current || !notch.current) return undefined;
    const parts = {
      root: root.current,
      canvas: canvas.current,
      playhead: playhead.current,
      notch: notch.current,
    };
    const strip = new StripController(player, parts, resolve, {
      onGap: canTrim ? (change) => callbacks.current.onGap?.(change) : undefined,
      onLength: canFit ? (change) => callbacks.current.onLength?.(change) : undefined,
      onHover: setHover,
      onView: (toX) => {
        placePins(pins.current, toX);
        placeBands(belt.current, toX);
      },
    });
    controller.current = strip;
    strips.set(parts.root, strip);
    return () => {
      controller.current = undefined;
      strip.dispose();
    };
  }, [player, resolve, canTrim, canFit]);

  useLayoutEffect(() => {
    if (film) controller.current?.setFilm(film);
  }, [film, player, resolve, canTrim, canFit]);

  useLayoutEffect(() => controller.current?.invalidate(), [range]);
  useLayoutEffect(() => controller.current?.setMarked(marked), [marked, player, resolve, canTrim, canFit]);
  useLayoutEffect(() => controller.current?.setTool(tool), [tool, player, resolve, canTrim, canFit]);
  useLayoutEffect(() => {
    const strip = controller.current;
    if (strip) placePins(pins.current, strip.toX);
  }, [markers]);
  useLayoutEffect(() => {
    const strip = controller.current;
    if (strip) placeBands(belt.current, strip.toX);
  }, [bands]);
  useSpokenPosition(player, root);

  const zoom = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey) return;
    if (event.key === "+" || event.key === "=") controller.current?.zoomBy(1.5);
    else if (event.key === "-") controller.current?.zoomBy(1 / 1.5);
    else if (event.key === "0") controller.current?.fit();
    else return;
    event.preventDefault();
  };

  return (
    <div className="alm-strip-box">
      <div
        ref={root}
        className="alm-strip"
        role="slider"
        tabIndex={0}
        aria-label="Film"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuenow={0}
        onKeyDown={zoom}
      >
        <canvas ref={canvas} aria-hidden="true" />
        <div ref={belt} className="alm-strip-bands">
          {bands?.map(({ id, at, frames, label, fraction, isIdle }) => (
            <span
              key={id}
              data-at={at}
              data-frames={frames}
              data-tip={label}
              data-tip-side="top"
              data-idle={isIdle || undefined}
              style={{ "--done": fraction ?? 0 }}
                         />
          ))}
        </div>
        <div ref={notch} className="alm-strip-notch" aria-hidden="true" />
        <div ref={playhead} className="alm-strip-playhead" aria-hidden="true" />
      </div>
      <div ref={pins} className="alm-strip-pins">
        {markers?.map((marker) => (
          <BareButton
            key={marker.id}
            type="button"
            className="alm-strip-pin"
            data-frame={marker.frame}
            data-quiet={marker.quiet || undefined}
            data-done={marker.done || undefined}
            data-tip={marker.label}
            data-tip-side="top"
            aria-label={marker.label}
            onClick={() => {
              player.seek(marker.frame);
              onMarker?.(marker);
            }}
          />
        ))}
      </div>
      <HoverCard player={player} hover={hover} fps={film?.fps ?? 24} />
    </div>
  );
}

function placeBands(box: HTMLElement | null, toX: (frame: number) => number): void {
  for (const band of box?.children ?? []) {
    if (!(band instanceof HTMLElement)) continue;
    const [at, frames] = [Number(band.dataset.at), Number(band.dataset.frames)];
    const x = toX(at);
    band.style.transform = `translateX(${x.toFixed(1)}px)`;
    band.style.width = `${Math.max(3, toX(at + frames) - x - 2).toFixed(1)}px`;
  }
}

function placePins(box: HTMLElement | null, toX: (frame: number) => number): void {
  if (!box) return;
  const width = box.clientWidth;
  for (const pin of box.children) {
    if (!(pin instanceof HTMLElement)) continue;
    const x = toX(Number(pin.dataset.frame));
    pin.style.transform = `translateX(${x.toFixed(1)}px)`;
    pin.hidden = x < -6 || x > width + 6;
  }
}

/** Keeps the slider's value right for a screen reader, without a render each frame. */
function useSpokenPosition(player: FilmPlayer, target: { current: HTMLElement | null }): void {
  useEffect(() => {
    let spoken = 0;
    const update = (): void => {
      const { film, status } = player.getState();
      const now = performance.now();
      if (!film || !target.current || (status === "playing" && now - spoken < 500)) return;
      spoken = now;
      const { frame } = player;
      const scene = sceneAt(film, frame);
      const place = scene ? `, scene ${scene.number}${scene.title ? `, ${scene.title}` : ""}` : "";
      target.current.setAttribute("aria-valuemax", String(Math.max(0, film.frames - 1)));
      target.current.setAttribute("aria-valuenow", String(frame));
      target.current.setAttribute("aria-valuetext", formatTimecode(frame, film.fps) + place);
    };
    update();
    const stops = [player.onFrame(update), player.subscribe(update)];
    return () => {
      for (const stop of stops) stop();
    };
  }, [player, target]);
}
