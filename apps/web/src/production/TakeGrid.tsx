import { useEffect, useLayoutEffect, useMemo } from "react";
import { spanOf } from "../film";
import { Compare, type ProjectFilm, Stage, SyncGrid, type SyncItem } from "../player";
import { useSelect } from "../store";
import type { Shot } from "../story/read";
import { type Take, takesOf, watchable } from "./read";

const MOST = 4;

/** The newest takes that can be watched, oldest first, so 1 to 4 stay where they are as he looks. */
export function useChoices(shot: Shot | undefined): Take[] {
  return useSelect((store) => {
    if (!shot) return [];
    return watchable(takesOf(store, shot))
      .filter(({ data }) => store.get("asset", data.assetId)?.data.media === "video")
      .slice(-MOST);
  });
}

type StageProps = { film: ProjectFilm; shot: Shot };

/** Plays one shot of the film over and over, for as long as takes of it are on the stage. */
function useShotLoop({ film, shot }: StageProps): void {
  const { player } = film;
  useLayoutEffect(() => {
    const giveBack = film.lend();
    return () => {
      player.loop();
      giveBack();
    };
  }, [film, player]);
  useEffect(() => {
    const now = player.getState().film;
    const span = now && spanOf(now, { shotId: shot.id });
    if (span) player.loop(span);
  }, [player, shot.id]);
}

type GridProps = StageProps & { takes: readonly Take[]; inFilm: string | undefined; held: string | undefined; onHold: (id: string) => void; onPick: (take: Take) => void };

/** Takes side by side, each in the film itself. So the lines, the music and the timing are the same under all of them. */
export function TakeGrid({ film, shot, takes, inFilm, held, onHold, onPick }: GridProps) {
  useShotLoop({ film, shot });
  // A pause he trims here changes every one of them.
  const beats = useSelect((store) => store.list("beat", shot.projectId));
  const films = useMemo(
    () =>
      takes.flatMap((take): SyncItem[] => {
        const made = film.filmWith({ [shot.id]: take.id });
        return made ? [{ id: take.id, label: `Take ${take.data.number}`, film: made }] : [];
      }),
    [film, shot, takes, beats],
  );
  const pick = (id: string | undefined) => {
    const take = takes.find((one) => one.id === id);
    if (take) onPick(take);
  };
  return (
    <Stage
      player={film.player}
      picture={<SyncGrid player={film.player} items={films} pickedId={inFilm} onPick={pick} heldId={held} onHold={onHold} />}
      actions={{ onPick: (number) => pick(takes[number - 1]?.id), onGap: film.setGap }}
    />
  );
}

type VersusProps = StageProps & { take: Take; before: Take | undefined };

/** The film as it is, against the film with this take. For the take that is in it, before is how it was with none. */
export function Versus({ film, shot, take, before }: VersusProps) {
  useShotLoop({ film, shot });
  const films = useMemo(() => {
    const [old, now] = [film.filmWith({ [shot.id]: before?.id ?? null }), film.filmWith({ [shot.id]: take.id })];
    return old && now && { old, now };
  }, [film, shot, take, before]);
  if (!films) return null;
  return <Compare player={film.player} before={films.old} after={films.now} beforeLabel={before ? `Take ${before.data.number}` : "Before"} afterLabel={`Take ${take.data.number}`} />;
}
