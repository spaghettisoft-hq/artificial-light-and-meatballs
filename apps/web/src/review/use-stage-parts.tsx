import { useMemo } from "react";
import { Compare, type OnStage, type ProjectFilm, useOnStage } from "../player";
import type { EntityOf } from "../protocol";
import { useStore } from "../store";
import { ComposerDock } from "./Composer";
import { nameOfCut } from "./CutBar";
import { Pointer } from "./Pointer";
import { Screening } from "./Screening";
import type { Composer } from "./use-composer";
import type { Review } from "./use-review";
import type { Versus } from "./use-versus";

type StageParts = {
  projectFilm: ProjectFilm;
  review: Review;
  composer: Composer;
  versus: Versus | null;
  cuts: readonly EntityOf<"cut">[];
  cutId: string | undefined;
  beforeId: string | undefined;
  isScreening: boolean;
  onScreening: (on: boolean) => void;
};

/** Puts this room's parts on the stage and the strip: pointing, the note in full screen, two cuts, and the screening. */
export function useStageParts(parts: StageParts): void {
  const { projectFilm, review, composer, versus, cuts, cutId, beforeId, isScreening, onScreening } = parts;
  const { player } = projectFilm;
  const { open, selected } = review;
  const store = useStore();
  const region = composer.draft ? composer.draft.region : selected?.data.target.region;

  const instead = useMemo(() => {
    if (isScreening) return <Screening projectFilm={projectFilm} onLeave={() => onScreening(false)} />;
    if (!versus) return undefined;
    return <Compare player={player} before={versus.before} after={versus.after} beforeLabel={nameOfCut(cuts, beforeId)} afterLabel={nameOfCut(cuts, cutId)} />;
  }, [isScreening, onScreening, projectFilm, player, versus, cuts, beforeId, cutId]);

  const onStage = useMemo<OnStage>(
    () => ({
      ...(instead && { instead }),
      ...(versus && { marked: versus.marked }),
      over: <Pointer region={region} onStart={() => player.pause()} onPoint={(box) => composer.open({ region: box })} />,
      dock: <ComposerDock composer={composer} player={player} />,
      onScreening: () => onScreening(true),
      onMarker: ({ id }) => {
        const note = store.get("note", id);
        if (note) open(note);
      },
    }),
    [instead, versus, region, player, composer, onScreening, store, open],
  );
  useOnStage(projectFilm, onStage);
}
