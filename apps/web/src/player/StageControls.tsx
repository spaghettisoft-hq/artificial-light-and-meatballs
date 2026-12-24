import type { ReactElement, ReactNode } from "react";
import { IconButton } from "../ui";
import { Captions, Lightbulb, Maximize, Minimize, Pause, Play, Volume2, VolumeX } from "../ui/icons";
import type { FilmPlayer } from "./player";
import { usePlayerState } from "./use-player";

type StageControlsProps = {
  player: FilmPlayer;
  captions: boolean;
  onCaptions: () => void;
  full: boolean;
  onFull: () => void;
  screening: boolean;
  onScreening: () => void;
  children?: ReactNode;
};

/** Everything here has a key, so this bar is for learning the keys and for thumbs. */
export function StageControls(props: StageControlsProps): ReactElement {
  const { player, captions, onCaptions, full, onFull, screening, onScreening, children } = props;
  const { muted, film } = usePlayerState(player);
  return (
    <>
      <PlayButton player={player} />
      <div className="alm-stage-more">
        {children}
        <IconButton
          label={muted ? "Sound on" : "Mute"}
          keys="m"
          pressed={muted}
          icon={muted ? <VolumeX /> : <Volume2 />}
          onClick={() => player.setMuted(!muted)}
        />
        {film && film.captions.length > 0 && (
          <IconButton
            label="Captions"
            keys="s"
            pressed={captions}
            icon={<Captions />}
            onClick={onCaptions}
          />
        )}
        <IconButton
          label="House lights"
          keys="shift+f"
          pressed={screening}
          icon={<Lightbulb />}
          onClick={onScreening}
        />
        <IconButton
          label={full ? "Leave full screen" : "Full screen"}
          keys="f"
          icon={full ? <Minimize /> : <Maximize />}
          onClick={onFull}
        />
      </div>
    </>
  );
}

export function PlayButton({ player }: { player: FilmPlayer }): ReactElement {
  const { status, rate } = usePlayerState(player);
  const playing = status === "playing";
  return (
    <div className="alm-stage-play">
      <IconButton
        label={playing ? "Pause" : status === "waiting" ? "Next" : "Play"}
        keys="space"
        icon={playing ? <Pause /> : <Play />}
        onClick={() => player.toggle()}
      />
      {rate !== 1 && playing && <span className="data">{rate}×</span>}
    </div>
  );
}
