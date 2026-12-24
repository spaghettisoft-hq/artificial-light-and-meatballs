import "./stage.css";
import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { HouseSeats } from "../art";
import { Timecode } from "../ui";
import { CaptionLine, type CaptionMode } from "./CaptionLine";
import { type PlayerKeyActions, usePlayerKeys } from "./keys";
import type { FilmPlayer } from "./player";
import { useScreening } from "./screening";
import { StageControls } from "./StageControls";
import { useFrame, usePlayerState } from "./use-player";
import { useFullscreen } from "./use-fullscreen";
import { useQuiet } from "./use-quiet";

export type StageProps = {
  player: FilmPlayer;
  /** Room actions for the keyboard: notes, picks and pauses. */
  actions?: Omit<PlayerKeyActions, "onCaptions" | "onFullscreen">;
  /** Extra controls at the end of the bar, such as a score switcher. */
  children?: ReactNode;
  /** Shown instead of the player's own picture, such as takes side by side. */
  picture?: ReactNode;
  /** Lies on the picture, in its own shape. */
  over?: ReactNode;
  /** Shown under the picture only while it fills the screen. */
  dock?: ReactNode;
};

/** The picture on black, with controls that step back while it plays. */
export function Stage({ player, actions, children, picture, over, dock }: StageProps): ReactElement {
  const root = useRef<HTMLElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [captions, setCaptions] = useState<CaptionMode>("unheard");
  const { film, status } = usePlayerState(player);
  const [full, toggleFull] = useFullscreen(root);
  const [screening, setScreening] = useScreening(frame);
  const quiet = useQuiet(root, status === "playing");
  const toggleCaptions = useCallback(
    () => setCaptions((mode) => (mode === "all" ? "none" : "all")),
    [],
  );
  const dim = useCallback(() => setScreening((on) => !on), [setScreening]);
  const toggleScreening = actions?.onScreening ?? dim;

  usePlayerKeys(player, {
    ...actions,
    onCaptions: toggleCaptions,
    onFullscreen: toggleFull,
    onScreening: toggleScreening,
  });

  const ratio = film ? film.width / film.height : 16 / 9;
  return (
    <section
      ref={root}
      className="alm-stage"
      aria-label="Stage"
      data-quiet={quiet || undefined}
      data-full={full || undefined}
    >
      <div className="alm-stage-area">
        {/* The whole picture is the play button. Space does the same from anywhere. */}
        <div
          ref={frame}
          className="alm-stage-frame"
          style={{ "--ratio": ratio }}
          onClick={() => player.toggle()}
          onDoubleClick={toggleFull}
        >
          {picture ?? <Picture player={player} />}
          <CaptionLine player={player} mode={captions} />
          {over}
        </div>
      </div>
      {screening && !full && createPortal(<HouseSeats />, document.body)}
      {dock && <div className="alm-stage-dock">{dock}</div>}
      <div className="alm-stage-bar">
        <StageTime player={player} />
        <StageControls
          player={player}
          captions={captions === "all"}
          onCaptions={toggleCaptions}
          full={full}
          onFull={toggleFull}
          screening={screening}
          onScreening={toggleScreening}
        >
          {children}
        </StageControls>
      </div>
    </section>
  );
}

function Picture({ player }: { player: FilmPlayer }): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  useDeck(player, host);
  return <div ref={host} className="alm-stage-picture" />;
}

/** Draws the player's film into an element for as long as it is mounted. */
export function useDeck(player: FilmPlayer, host: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    if (!host.current) return undefined;
    const deck = player.attach(host.current);
    return () => player.detach(deck);
  }, [player, host]);
}

function StageTime({ player }: { player: FilmPlayer }): ReactElement {
  const frame = useFrame(player);
  const { film } = usePlayerState(player);
  const fps = film?.fps ?? 24;
  return (
    <p className="alm-stage-time">
      <Timecode frame={frame} fps={fps} />
      <span aria-hidden="true"> / </span>
      <Timecode frame={film?.frames ?? 0} fps={fps} />
    </p>
  );
}
