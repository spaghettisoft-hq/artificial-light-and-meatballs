import { useCallback, useEffect, useState } from "react";
import { type EntityOf, type ExportProblem, isKind, newId } from "../../protocol";
import { useSelect, useStore } from "../../store";
import { allSent } from "../actions";
import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";
import { type Audience, choose, type Choices, FOR_GUESTS, type Limits, presetsFor } from "./choices";

type Job = EntityOf<"job">;
export type Export = {
  /** What stands in the way. The export goes on by itself once this is empty. */
  problems: readonly ExportProblem[];
  isChecking: boolean;
  /** The latest one for this cut, running or done. */
  job: Job | undefined;
  /** With an audience, for them this once and from now on. */
  start: (audience?: Audience) => void;
  /** A page for guests, this once. What he usually makes stays as it is. */
  makePage: () => void;
  /** It can't be for private review instead. */
  isForGuests: boolean;
  leave: () => void;
};

/** Checks the rights, then makes the files while he goes on working. */
export function useExport(desk: Desk, cut: Cut, choices: Choices, limits: Limits): Export {
  const store = useStore();
  /** He asked for it, and it has not started yet. */
  const [wanted, setWanted] = useState<Choices | null>(null);
  const [problems, setProblems] = useState<readonly ExportProblem[]>([]);
  const [isChecking, setChecking] = useState(false);
  const jobs = useSelect((each) => each.list("job", cut.projectId ?? "").filter(({ data }) => data.type === "export" && data.input.cutId === cut.id));
  const job = jobs.reduce<Job | undefined>((latest, each) => (latest && latest.id > each.id ? latest : each), undefined);
  // Anything he changes may be what was in the way.
  const facts = useSelect((each) => [each.get("cut", cut.id)?.rev, each.waitingCount, ...problems.map(({ kind, id }) => (isKind(kind) && id ? each.get(kind, id)?.rev : undefined))]);

  useEffect(() => {
    if (!wanted) return undefined;
    let isOver = false;
    /** From here on it runs by itself, whatever he changes. */
    let hasStarted = false;
    const check = async () => {
      setChecking(true);
      try {
        await allSent(store);
        const found = await store.api.checkExport(cut.id, wanted.audience);
        if (isOver) return;
        setProblems(found);
        if (found.length > 0) return;
        hasStarted = true;
        setWanted(null);
        const input = { cutId: cut.id, presets: presetsFor(wanted, limits, wanted === FOR_GUESTS ? undefined : desk.player.frame), audience: wanted.audience };
        await store.api.createJob({ id: newId(), type: "export", projectId: cut.projectId, input });
      } catch (error) {
        if (isOver && !hasStarted) return;
        setWanted(null);
        store.say(error instanceof Error && error.name === "RequestError" ? error.message : "The studio can’t be reached. The cut is safe on this device.");
      } finally {
        setChecking(false);
      }
    };
    void check();
    return () => {
      isOver = true;
    };
  }, [wanted, facts, store, cut.id, cut.projectId, desk, limits]);

  const start = useCallback(
    (audience = choices.audience) => {
      desk.flush();
      choose({ audience });
      setWanted({ ...choices, audience });
    },
    [desk, choices],
  );
  const makePage = useCallback(() => {
    desk.flush();
    setWanted(FOR_GUESTS);
  }, [desk]);
  const leave = useCallback(() => {
    setWanted(null);
    setProblems([]);
  }, []);
  return { problems: wanted ? problems : [], isChecking, job, start, makePage, isForGuests: wanted?.files.every((kind) => kind === "page") ?? false, leave };
}
