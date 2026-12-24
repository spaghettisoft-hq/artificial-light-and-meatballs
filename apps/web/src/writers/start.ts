import { startWork, stopRun, type Work, workOf } from "../crew/jobs";
import { drawRest } from "../production/draw-rest";
import { runNow } from "../production/going";
import { type JobInputs, newId } from "../protocol";
import type { Store } from "../store";
import { scenesOf } from "../story/read";
import { keptIn, lastRound, roundOf, startWriters } from "./rounds";

/**
 * From his idea to a storyboard that is drawn, with nothing more to press. An idea can be a page long and have
 * whole conversations in it, and it still goes to the writers.
 */
export function startRun(store: Store, projectId: string): void {
  startWriters(store, projectId, newId());
}

/** The same without the writers and the editor: his own words become the scenes. Only he can say that they are the script. */
export function startFromScript(store: Store, projectId: string): void {
  startWork(store, "write", projectId, { from: "idea", run: newId() });
}

/** Goes on with the first thing that is missing, after he stopped it or something broke. */
export function goOn(store: Store, projectId: string): void {
  if (scenesOf(store, projectId).length > 0) {
    drawRest(store, projectId);
    return;
  }
  const [asked, pitching] = [workOf(store, "write", projectId).at(-1), workOf(store, "pitch", projectId).at(-1)];
  // What he asked for last is what he wants, such as his own script and not the drafts from before it.
  if (asked && ["failed", "cancelled"].includes(asked.status) && !(pitching && madeAt(pitching) > madeAt(asked))) {
    startWork(store, "write", projectId, { ...(asked.input as JobInputs["write"]), run: newId() });
    return;
  }
  const pitches = store.list("pitch", projectId);
  const round = lastRound(pitches);
  if (roundOf(pitches, round).some(({ data }) => data.status === "ready")) startWork(store, "write", projectId, { from: "drafts", round, run: newId() });
  else startRun(store, projectId);
}

/** The part of an id that says when. The steps of one run have the same. */
const madeAt = ({ id }: Work): string => id.slice(0, 13);

/** The pick and every line he kept become the script, and then the drawings. His choice ends what went on without it. */
export function writeIt(store: Store, projectId: string, pitchId: string): void {
  const before = runNow(store, projectId);
  const kept = keptIn(store.list("pitch", projectId));
  startWork(store, "write", projectId, { pitchId, keptLineIds: kept.map(({ line }) => line.id), run: newId() });
  if (before?.state === "going" || before?.state === "waiting") void stopRun(store, before.id);
}
