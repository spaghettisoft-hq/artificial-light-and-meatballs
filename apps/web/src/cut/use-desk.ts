import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ProjectFilm } from "../player";
import { moveTo, useSpot } from "../shell/router";
import { useSelect, useStore } from "../store";
import { cutsOf, cutToOpen } from "./actions";
import { Desk } from "./desk";
import type { Cut, Edit } from "./edit/shots";

type OnTable = { cut: Cut | undefined; cuts: Cut[] };

/** Every cut there is, and the one that the address names, or else the one to open. */
export function useCut(projectId: string): OnTable {
  const wanted = useSpot((at) => at.cut);
  const cuts = useSelect((each) => cutsOf(each, projectId));
  const open = useSelect((each) => cutToOpen(each, projectId, cuts)?.id);
  return { cuts, cut: cuts.find(({ id }) => id === wanted) ?? cuts.find(({ id }) => id === open) };
}

/** The desk for as long as this is on screen, and the cut that lies on it. */
export function useDesk(projectFilm: ProjectFilm): OnTable & { desk: Desk } {
  const store = useStore();
  const wanted = useSpot((at) => at.cut);
  const isHere = useSelect((each) => each.hasProject(projectFilm.projectId));
  const { cut, cuts } = useCut(projectFilm.projectId);
  const desk = useMemo(() => new Desk(store, projectFilm, (id) => moveTo({ cut: id })), [store, projectFilm]);
  // The cut is on the table before the desk takes the stage, so nothing else flashes by.
  useEffect(() => desk.show(cut?.id), [desk, cut?.id]);
  useEffect(() => desk.open(), [desk]);
  // The address says which cut it is, so whatever he does next is about the same one. Until the film is here, the one it names may still come.
  useEffect(() => {
    if (isHere && cut?.id !== wanted) moveTo({ cut: cut?.id });
  }, [isHere, cut?.id, wanted]);
  return { desk, cut, cuts };
}

/** The cut as it is on the strip, also while something is being moved. */
export const useEdit = (desk: Desk): Edit | undefined => useSyncExternalStore(desk.subscribe, () => desk.edit);
