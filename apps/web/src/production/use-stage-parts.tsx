import { useMemo } from "react";
import { type OnStage, type ProjectFilm, useFrame, useOnStage, usePlayerState } from "../player";
import { useSelect, useStore } from "../store";
import { isLocked, type Shot } from "../story/read";
import { Framing } from "./Framing";
import { pickTake } from "./shots";
import { coveredBeats, frameOf, shotName, shotsInOrder, type Take, takeInFilm } from "./read";
import { type Standing, standingOf } from "./standing";
import { TakeGrid, Versus } from "./TakeGrid";
import { OnTheWay } from "./Threading";

type Running = Extract<Standing, { type: "running" }>;

type StageParts = {
  film: ProjectFilm;
  projectId: string;
  shot: Shot | undefined;
  choices: readonly Take[];
  held: Take | undefined;
  show: "takes" | "versus" | undefined;
  isDirecting: boolean;
  beatId: string | undefined;
  onHold: (id: string) => void;
};

/** Puts this room's parts on the stage and the strip: takes side by side, the framing of a move, and film on its way. */
export function useStageParts({ film, projectId, shot, choices, held, show, isDirecting, beatId, onHold }: StageParts): void {
  const store = useStore();
  const { film: playing } = usePlayerState(film.player);
  const running = useRunning(projectId);
  const still = useSelect((each) => (shot && isDirecting ? frameOf(each, shot) : undefined));
  const beat = useSelect((each) => {
    if (!shot || !isDirecting) return undefined;
    const beats = coveredBeats(each, shot);
    return beats.find(({ id }) => id === beatId) ?? beats[0];
  });
  const locked = useSelect((each) => isLocked(each.get("scene", shot?.data.sceneId)));

  const current = useSelect((each) => shot && takeInFilm(each, shot));

  const instead = useMemo(() => {
    if (!shot || !show) return undefined;
    if (show === "takes") {
      return <TakeGrid film={film} shot={shot} takes={choices} inFilm={shot.data.pickedTakeId} held={held?.id} onHold={onHold} onPick={(take) => pickTake(store, shot, take)} />;
    }
    if (!held) return undefined;
    return <Versus film={film} shot={shot} take={held} before={current?.id === held.id ? undefined : current} />;
  }, [show, film, shot, choices, held, current, onHold, store]);

  const over = useMemo(() => {
    if (beat && still && !locked) return <Framing key={beat.id} film={film} beat={beat} still={still} />;
    return <NowThreading film={film} running={running} />;
  }, [film, beat, still, locked, running]);

  const bands = useMemo(
    () =>
      running.flatMap(({ shotId, name, standing }) => {
        const span = playing?.shots.find(({ id }) => id === shotId);
        return span ? [{ id: shotId, at: span.at, frames: span.frames, fraction: standing.fraction, label: `${name}: ${standing.message}`, isIdle: standing.isQueued }] : [];
      }),
    [running, playing],
  );
  const onStage = useMemo<OnStage>(() => ({ ...(instead && { instead }), over, bands }), [instead, over, bands]);
  useOnStage(film, onStage);
}

type OnItsWay = { shotId: string; name: string; standing: Running };

function useRunning(projectId: string): readonly OnItsWay[] {
  const text = useSelect((store) =>
    JSON.stringify(
      shotsInOrder(store, projectId).flatMap((shot) => {
        const standing = standingOf(store, shot);
        return standing.type === "running" ? [{ shotId: shot.id, name: shotName(store, shot), standing }] : [];
      }),
    ),
  );
  // The text was made just above.
  return useMemo(() => JSON.parse(text) as OnItsWay[], [text]);
}

/** While the film rests on a shot whose take is being made. While it plays, nothing covers it. */
function NowThreading({ film, running }: { film: ProjectFilm; running: readonly OnItsWay[] }) {
  const { film: playing, status } = usePlayerState(film.player);
  const frame = useFrame(film.player);
  const here = playing?.shots.find(({ at, frames, id }) => frame >= at && frame < at + frames && running.some(({ shotId }) => shotId === id));
  const found = status === "playing" ? undefined : running.find(({ shotId }) => shotId === here?.id);
  return <OnTheWay running={found?.standing} />;
}
