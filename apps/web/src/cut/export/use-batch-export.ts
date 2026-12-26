import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as z from "zod/mini";
import { type EntityOf, type ExportProblem, isKind, newId } from "../../protocol";
import { listed } from "../../clearing/Question";
import { type Store, useSelect, useStore } from "../../store";
import { keepLocal, readLocal } from "../../store/local";
import { allSent } from "../actions";
import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";
import { editionsOf, familyOf, latestOf } from "../family/names";
import { type Audience, choose, type Choices, type FileKind, filesThatFit, limitsFor, planFor, presetsOf } from "./choices";
import { keepsClaim } from "./fixes";

type Job = EntityOf<"job">;
/** One cut of the film, and how far its files are. */
export type BatchItem = { cut: Cut; isChosen: boolean; job: Job | undefined; /** Why the studio would not start it. */ refusal: string | undefined };
/** The cuts that wait for the same answers. Shapes of one film mostly do, so he is asked once. */
export type Blocked = { cuts: readonly Cut[]; problems: readonly ExportProblem[] };

export type Batch = {
  isOpen: boolean;
  open: () => void;
  close: () => void;
  /** The film, its versions and its Shorts. */
  items: readonly BatchItem[];
  toggle: (cutId: string) => void;
  /** Every one of them, or none. */
  chooseAll: (isIn: boolean) => void;
  /** What stands in the way. Nothing at all is made until this is empty. */
  blocked: readonly Blocked[];
  /** Those he asked for that have nothing in their way. */
  free: readonly Cut[];
  isChecking: boolean;
  isRunning: boolean;
  start: (audience?: Audience) => void;
  /** Goes on without the cuts that have something in their way. */
  leaveOut: () => void;
  leave: () => void;
  /** The exports of the last time, for all their files. */
  made: readonly Job[];
};

const saved = z.array(z.object({ cutId: z.string(), jobId: z.string() }));
type Made = z.infer<typeof saved>;
/** What he asked for when he pressed the button. Nothing that comes along later gets into it by itself. */
type Wanted = {
  choices: Choices;
  /** What the line above the button said it makes. */
  files: readonly FileKind[];
  cutIds: readonly string[];
  /** Every cut there was. One of his that is approved may have gone on in a later one since. */
  known: ReadonlySet<string>;
  /** The film they are all of. */
  filmId: string | undefined;
  /** Those that went out before one of the others changed. */
  sent: Made;
};
/** One cut as it was checked. Only that goes out. */
type Checked = { cutId: string; rev: number | undefined; presets: string[]; problems: ExportProblem[] };

/** What was started together is still together after a reload. It is only a list of jobs, and each is in the studio anyway. */
const keyOf = (projectId: string): string => `alm.batch.${projectId}`;
function lastOf(projectId: string): Made {
  try {
    return saved.parse(JSON.parse(readLocal(keyOf(projectId)) ?? "[]"));
  } catch {
    return [];
  }
}

const isBusy = (job: Job | undefined): boolean => job?.data.status === "queued" || job?.data.status === "running";
const isSame = (a: Choices, b: Choices): boolean => a.audience === b.audience && a.burn === b.burn && a.files.join() === b.files.join();

/** Checks the rights of every cut he chose, and only when nothing is in the way of any, makes the files of each. */
export function useBatchExport(desk: Desk, projectId: string, cut: Cut | undefined, cuts: readonly Cut[], choices: Choices): Batch {
  const store = useStore();
  const [made, setMade] = useState(() => lastOf(projectId));
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(new Map());
  /** What he took out. Everything else goes, also the next version of a cut he changes before he asks. */
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  /** He asked for it, and it has not started yet. */
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const [found, setFound] = useState<readonly { cutId: string; problems: ExportProblem[] }[]>([]);
  /** From the first check until the studio has answered about the last file. */
  const [isWorking, setWorking] = useState(false);
  /** He went to another film or changed his mind, so what hasn't started yet doesn't start by itself any more. */
  const hasLeft = useRef(false);

  const filmId = (cut && editionsOf(cut, cuts)[0]?.id) ?? cut?.id;
  const [shownId, setShownId] = useState(filmId);
  if (shownId !== filmId) {
    setShownId(filmId);
    setLeft(new Set());
  }
  // Another film, or other files, is another question. He presses the button again.
  if (wanted && (wanted.filmId !== filmId || !isSame(wanted.choices, choices))) {
    setWanted(null);
    setFound([]);
  }
  useEffect(
    () => () => {
      hasLeft.current = true;
    },
    [filmId],
  );

  const jobs = useSelect((each) => made.flatMap(({ jobId }) => each.get("job", jobId) ?? []));
  const isRunning = jobs.some(isBusy);
  const [isOpen, setOpen] = useState(isRunning);
  const family = useMemo(() => (cut ? familyOf(cut, cuts) : []), [cut, cuts]);
  const chosen = family.filter(({ id }) => !left.has(id));
  const asked = wanted ? wanted.cutIds.flatMap((id) => latestOf(id, wanted.known, cuts) ?? []) : [];
  const going = wanted ? asked.filter((each) => filesThatFit(wanted.files, wanted.choices.audience, limitsFor(each, cuts)).length > 0) : [];
  const goingIds = going.map(({ id }) => id).join();
  /** Each of them is a draft by now. */
  const isPageLost = asked.length > 0 && going.length === 0 && wanted?.files.includes("page") === true;
  const inTheWay = found.flatMap(({ cutId, problems }) => {
    const now = wanted && latestOf(cutId, wanted.known, cuts);
    return now ? [{ cut: now, problems }] : [];
  });
  // Until there is an answer, he is about to get one.
  const isChecking = isWorking || (wanted !== null && found.length === 0);
  // Anything he changes may be what was in the way.
  const facts = useSelect((each) => [...going.map(({ id }) => each.get("cut", id)?.rev), each.waitingCount, ...found.flatMap(({ problems }) => problems.map(({ kind, id }) => (isKind(kind) && id ? each.get(kind, id)?.rev : undefined)))]);

  useEffect(() => {
    if (!wanted) return undefined;
    if (goingIds === "") {
      // Nothing of it is left to make. What he made before stays where it is.
      setWanted(null);
      setFound([]);
      if (isPageLost) store.say("Only an approved cut gets a page for guests.");
      return undefined;
    }
    let isOver = false;
    /** From here on it runs by itself, whatever he changes. */
    let hasStarted = false;
    const check = async () => {
      setWorking(true);
      try {
        await allSent(store);
        const all = await Promise.all(goingIds.split(",").map((cutId) => checkOne(store, desk, { cutId, projectId, wanted })));
        if (isOver) return;
        const blocked = all.filter(({ problems }) => problems.length > 0);
        setFound(blocked);
        if (blocked.length > 0) return;
        hasStarted = true;
        setWanted(null);
        let { sent } = wanted;
        if (sent.length === 0) setRefused(new Map());
        // One after the other, so they are made in the order he sees. One that is refused doesn't keep the others.
        for (const [index, { cutId, rev, presets }] of all.entries()) {
          await allSent(store);
          if (store.get("cut", cutId)?.rev !== rev) {
            // Nobody has checked what it is now. It and the ones after it are checked again.
            const rest = all.slice(index).map((each) => each.cutId);
            if (hasLeft.current) store.say(changedLine(store, rest));
            else setWanted({ ...wanted, cutIds: rest, sent });
            return;
          }
          const jobId = newId();
          sent = [...sent, { cutId, jobId }];
          setMade(sent);
          keepLocal(keyOf(projectId), JSON.stringify(sent));
          const input = { cutId, ...(rev !== undefined && { rev }), presets, audience: wanted.choices.audience };
          try {
            await store.startJob({ id: jobId, type: "export", projectId, input });
          } catch (error) {
            setRefused((now) => new Map([...now, [jobId, sentenceOf(error)]]));
          }
        }
      } catch (error) {
        if (isOver && !hasStarted) return;
        setWanted(null);
        store.say(sentenceOf(error));
      } finally {
        // One that was overtaken has no say. A later check is still under way, or he has left.
        if (!isOver || hasStarted) setWorking(false);
      }
    };
    void check();
    return () => {
      isOver = true;
      if (!hasStarted) setWorking(false);
    };
  }, [wanted, goingIds, isPageLost, facts, store, projectId, desk]);

  /** Another choice is another question, so he presses the button again. */
  const leave = useCallback(() => {
    hasLeft.current = true;
    setWanted(null);
    setFound([]);
  }, []);
  const start = (audience = choices.audience) => {
    if (isRunning || isChecking) return;
    const next = { ...choices, audience };
    const plan = planFor(next, wanted ? going : chosen, cuts);
    if (plan.going.length === 0) return;
    const known = new Set(cuts.map(({ id }) => id));
    desk.flush();
    choose({ audience });
    hasLeft.current = false;
    if (!wanted) setFound([]);
    setWanted({ choices: next, files: plan.files, cutIds: plan.going.map(({ id }) => id), known, filmId, sent: wanted?.sent ?? [] });
  };
  const items = family.map((each): BatchItem => {
    const mine = made.find(({ cutId }) => cutId === each.id);
    return { cut: each, isChosen: !left.has(each.id), job: jobs.find(({ id }) => id === mine?.jobId), refusal: mine && refused.get(mine.jobId) };
  });
  const isFree = ({ id }: Cut) => !inTheWay.some((each) => each.cut.id === id);
  return {
    isOpen, items, isChecking, isRunning, start, leave, made: jobs,
    open: useCallback(() => setOpen(true), []),
    close: useCallback(() => {
      setOpen(false);
      leave();
    }, [leave]),
    blocked: groupsOf(inTheWay, cut?.id),
    free: going.filter(isFree),
    toggle: (cutId) => {
      setLeft((now) => (now.has(cutId) ? new Set([...now].filter((id) => id !== cutId)) : new Set([...now, cutId])));
      leave();
    },
    chooseAll: (isIn) => {
      setLeft(new Set(isIn ? [] : family.map(({ id }) => id)));
      leave();
    },
    leaveOut: () => {
      setLeft((now) => new Set([...now, ...inTheWay.map((each) => each.cut.id)]));
      setWanted(wanted && { ...wanted, cutIds: going.filter(isFree).map(({ id }) => id) });
      setFound([]);
    },
  };
}

/** Asks what stands in the way of one cut, and remembers which version that is about and what this one gets. */
async function checkOne(store: Store, desk: Desk, { cutId, projectId, wanted: { files, choices } }: { cutId: string; projectId: string; wanted: Wanted }): Promise<Checked> {
  const cut = store.get("cut", cutId);
  const limits = cut && limitsFor(cut, store.list("cut", projectId).filter(({ data }) => data.sections.length > 0));
  // He stopped on a frame of the cut on the stage, and on none of the others.
  const presets = limits ? presetsOf(filesThatFit(files, choices.audience, limits), choices, desk.cut?.id === cutId ? desk.player.frame : undefined) : [];
  return { cutId, rev: cut?.rev, presets, problems: await store.api.checkExport(cutId, choices.audience) };
}

const sentenceOf = (error: unknown): string => (error instanceof Error && error.name === "RequestError" ? error.message : "The studio can’t be reached. The cut is safe on this device.");

const changedLine = (store: Store, cutIds: readonly string[]): string => {
  const names = cutIds.map((id) => store.get("cut", id)?.data.name ?? "a cut that is gone");
  return `The film changed while its files were being started, so there is nothing yet of ${listed(names)}. Export it again.`;
};

/** An approved cut that isn't on screen can't take his word about its own score, so it is asked about apart from the others. */
function groupsOf(found: readonly { cut: Cut; problems: readonly ExportProblem[] }[], shownId: string | undefined): Blocked[] {
  const groups = new Map<string, { cuts: Cut[]; problems: readonly ExportProblem[] }>();
  for (const { cut, problems } of found) {
    const isLocked = cut.id !== shownId && problems.some(({ id }) => keepsClaim(cut, id));
    const key = `${isLocked}/${problems.map(({ code, kind, id }) => `${code}/${kind}/${id}`).sort().join()}`;
    const group = groups.get(key) ?? { cuts: [], problems };
    group.cuts.push(cut);
    groups.set(key, group);
  }
  return [...groups.values()];
}
