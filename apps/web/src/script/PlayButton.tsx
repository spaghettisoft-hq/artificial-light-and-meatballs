import { usePlayerState } from "../player/use-player";
import { useProjectFilm } from "../player/project/project-film";
import { IconButton } from "../ui";
import { Pause, Play } from "../ui/icons";

/** Plays the film from here, for a hand with no keyboard. The stage has its own when it is on screen. */
export function PlayButton({ projectId }: { projectId: string }) {
  const { player } = useProjectFilm(projectId);
  const isPlaying = usePlayerState(player).status === "playing";
  return (
    <IconButton
      className="play-button"
      label={isPlaying ? "Pause" : "Play"}
      keys="space"
      icon={isPlaying ? <Pause /> : <Play />}
      // The press keeps the focus where it was, so the line he is on stays the one that plays.
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => player.toggle()}
    />
  );
}
