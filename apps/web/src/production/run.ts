import type { EntityOf } from "../protocol";
import { scenesOf, shotsOf } from "../story/read";
import type { Reader } from "../store/reader";
import { hasPicture, hasPictureInIt, waitsFor } from "./drawing";

type Job = EntityOf<"job">;

/** One press on an idea, and everything the studio does with it by itself: three drafts, one script, a drawing for each scene. */
export type Run = {
  id: string;
  step: "drafts" | "script" | "drawings";
  /** `waiting` is for something that is used up, and it goes on by itself. `failed` ended with something left to do. */
  state: "going" | "waiting" | "stopped" | "failed" | "done";
  /** Scenes that have a picture, of the ones that need one. */
  drawn: number;
  of: number;
  /** Scenes that couldn't be drawn or may not be, and that still have no picture. */
  missing: number;
  /** Scenes with somebody new, which are drawn once he has said yes to them. */
  waits: number;
  /** What it waits for, or what went wrong. */
  why?: string;
  /** When the last thing in it happened, by the studio's clock. */
  at: string;
};

const runOf = ({ data }: Job): string | undefined => (typeof data.input.run === "string" ? data.input.run : undefined);
const isLive = ({ data }: Job): boolean => data.status === "queued" || data.status === "running";
const didFail = ({ data }: Job): boolean => data.status === "failed";
const STEPS = [["draw", "drawings"], ["write", "script"]] as const;
/** What leads to the storyboard. The sketches of somebody new carry the same run, and no scene waits for them to end. */
const IN_A_RUN = new Set(["pitch", "write", "draw"]);

/** The newest run of a film. A step starts the next one before it ends, so a run without a job that is going is over. */
export function lastRun(store: Reader, projectId: string): Run | undefined {
  const all = store.list("job", projectId).filter((job) => IN_A_RUN.has(job.data.type) && runOf(job) !== undefined);
  // Ids sort by when they were made.
  const newest = all.reduce<Job | undefined>((best, job) => (best && best.id > job.id ? best : job), undefined);
  const id = newest && runOf(newest);
  if (!id) return undefined;
  const jobs = all.filter((job) => runOf(job) === id);
  const [type, step] = STEPS.find(([each]) => jobs.some(({ data }) => data.type === each)) ?? ["pitch", "drafts"];
  const latest = jobs.filter(({ data }) => data.type === type);
  const needing = scenesOf(store, projectId).filter((scene) => shotsOf(store, scene).length > 0 && hasPictureInIt(store, scene));
  const empty = needing.filter((scene) => !hasPicture(store, scene));
  const waiting = new Set(empty.filter((scene) => shotsOf(store, scene).slice(0, 1).some((shot) => waitsFor(store, shot).length > 0)).map(({ id: sceneId }) => sceneId));
  const isEmpty = new Set(empty.map(({ id: sceneId }) => sceneId).filter((sceneId) => !waiting.has(sceneId)));
  const failed = emptyOf(latest.filter((job) => step === "drawings" && didFail(job)).map(({ data }) => String(data.input.shotId)));
  // A drawing that failed is one scene without a picture. It is more than that when nobody went on to the next.
  const isLeft = latest.some(didFail) && (step !== "drawings" || isEmpty.size > failed.size);
  const state = stateOf(jobs, isLeft);
  // Somebody he blocked isn't drawn, and no job says so. What a script brought and nobody drew is missing too, once the run is over by itself.
  const written = all.flatMap(({ data }) => (data.type === "write" && Array.isArray(data.result?.shotIds) ? data.result.shotIds.map(String) : []));
  const isOver = step !== "drafts" && (state === "done" || state === "failed");
  const missing = new Set([...failed, ...(isOver ? emptyOf(written) : [])]).size;
  const why = state === "waiting" ? jobs.find(isLive)?.data.progress?.message : latest.findLast(didFail)?.data.error;

  function emptyOf(shotIds: readonly string[]): Set<string> {
    return new Set(shotIds.flatMap((shotId) => store.get("shot", shotId)?.data.sceneId ?? []).filter((sceneId) => isEmpty.has(sceneId)));
  }

  return {
    id, step, state,
    drawn: needing.length - empty.length,
    of: needing.length,
    missing,
    waits: waiting.size,
    ...(why && { why }),
    at: jobs.map(({ updatedAt }) => updatedAt).reduce((last, each) => (Date.parse(each) > Date.parse(last) ? each : last)),
  };
}

/** `isLeft` is whether there was more to do when it ended, as after a job that crashed again and again. */
function stateOf(jobs: readonly Job[], isLeft: boolean): Run["state"] {
  if (jobs.some(({ data }) => data.status === "cancelled")) return "stopped";
  const live = jobs.filter(isLive);
  if (live.length > 0) return live.every(({ data }) => data.status === "queued" && data.notBefore) ? "waiting" : "going";
  return isLeft ? "failed" : "done";
}

/** He has had this in front of him, on whichever device. */
const isSeen = (store: Reader, projectId: string, { at }: Run): boolean => Date.parse(store.get("project", projectId)?.data.seenAt ?? "") >= Date.parse(at);

/** What a film's cover says about its run. Nothing when there is none, or when he knows. `isReady` is to be watched. */
export type RunNews = { text: string; isReady: boolean };

export function runNews(store: Reader, projectId: string): RunNews | undefined {
  const run = lastRun(store, projectId);
  if (!run) return undefined;
  const { step, state, drawn, missing, of, why } = run;
  if (state === "waiting") return { text: why?.split(",")[0]?.replace(/^Drawing waits/, "Waits") ?? "Waiting", isReady: false };
  if (state === "going") return { text: step === "drawings" ? `Drawing ${Math.min(drawn + missing + 1, of)} of ${of}` : "Writing", isReady: false };
  if (state !== "done" || isSeen(store, projectId, run)) return undefined;
  if (drawn > 0) return { text: "Ready to watch", isReady: true };
  // A talk has no drawings. It is there to be read.
  return of === 0 && scenesOf(store, projectId).length > 0 ? { text: "Ready to read", isReady: false } : undefined;
}
