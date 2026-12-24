import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ProjectFilm } from "../player";
import { moveTo, useSpot } from "../shell/router";
import { useSelect, useStore } from "../store";
import { cutsOf, cutToOpen } from "./actions";
import { Desk } from "./desk";
import type { Cut, Edit } from "./edit/shots";

/** The desk for this room, and the cut that lies on it. */
export function useDesk(projectFilm: ProjectFilm): { desk: Desk; cut: Cut | undefined; cuts: Cut[] } {
  const store = useStore();
  const wanted = useSpot((at) => at.cut);
  const cuts = useSelect((each) => cutsOf(each, projectFilm.projectId));
  const open = useSelect((each) => cutToOpen(each, projectFilm.projectId, cuts)?.id);
  const cut = cuts.find(({ id }) => id === wanted) ?? cuts.find(({ id }) => id === open);
  const desk = useMemo(() => new Desk(store, projectFilm, (id) => moveTo({ cut: id })), [store, projectFilm]);
  // The cut is on the table before the desk takes the stage, so nothing else flashes by.
  useEffect(() => desk.show(cut?.id), [desk, cut?.id]);
  useEffect(() => desk.open(), [desk]);
  // The address says which cut it is, so Review opens the same one.
  useEffect(() => {
    if (cut?.id !== wanted) moveTo({ cut: cut?.id });
  }, [cut?.id, wanted]);
  return { desk, cut, cuts };
}

/** The cut as it is on the strip, also while something is being moved. */
export const useEdit = (desk: Desk): Edit | undefined => useSyncExternalStore(desk.subscribe, () => desk.edit);
