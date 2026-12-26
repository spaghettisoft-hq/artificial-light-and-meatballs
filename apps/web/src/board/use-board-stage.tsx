import { useMemo } from "react";
import { type OnStage, type ProjectFilm, useOnStage } from "../player";
import { Framing } from "../production/Framing";
import { coveredBeats, frameOf } from "../production/read";
import { useSelect } from "../store";
import { isLocked, type Shot } from "../story/read";
import { SafeZoneOverlay } from "./SafeZoneOverlay";

type BoardStage = {
  film: ProjectFilm;
  /** The shot whose camera is being directed. */
  shot: Shot | undefined;
  beatId: string | undefined;
  /** How much of the width the 9:16 guide leaves, while it is on. */
  share: number | undefined;
};

/** What Rough Cut lays on the picture: the two frames of a camera move, and over them the guide for a phone. The stage itself stays where it is. */
export function useBoardStage({ film, shot, beatId, share }: BoardStage): void {
  const still = useSelect((each) => shot && frameOf(each, shot));
  const beat = useSelect((each) => {
    const beats = shot ? coveredBeats(each, shot) : [];
    return beats.find(({ id }) => id === beatId) ?? beats[0];
  });
  const locked = useSelect((each) => isLocked(each.get("scene", shot?.data.sceneId)));
  const onStage = useMemo<OnStage>(() => {
    const framing = beat && still && !locked && <Framing key={beat.id} film={film} beat={beat} still={still} />;
    if (!framing && share === undefined) return {};
    return { over: <>{framing}{share !== undefined && <SafeZoneOverlay share={share} />}</> };
  }, [film, beat, still, locked, share]);
  useOnStage(film, onStage);
}
