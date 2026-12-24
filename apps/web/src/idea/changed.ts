import { isGoing, stopRun, workOf } from "../crew/jobs";
import { canPitch } from "../home/capture";
import { runNow } from "../production/going";
import { go, projectHref } from "../shell/router";
import { keep, kept } from "../shell/kept";
import type { Store } from "../store";
import { scenesOf } from "../story/read";
import { ideaMark } from "../writers/idea-mark";
import { startWriters } from "../writers/rounds";
import { startRun } from "../writers/start";

/** He said that the writers' work stays as it is, for the idea as it was then. Only on this device. */
const leftName = (projectId: string): string => `idea.left.${projectId}`;

/**
 * Whether his idea is another one than the newest round was written from, and he hasn't answered that yet. A
 * round from before ALM kept that says nothing, so it isn't asked about.
 */
export function hasNewIdea(store: Store, projectId: string): boolean {
  const project = store.get("project", projectId)?.data;
  if (!project?.idea?.trim() || !canPitch(project.type)) return false;
  const from = workOf(store, "pitch", projectId).at(-1)?.input.ideaMark;
  const now = ideaMark(project.idea);
  return typeof from === "string" && from !== now && kept(leftName(projectId)) !== now;
}

/**
 * Whether they write a round that belongs to no run, such as another one he asked for. Nothing can stop that,
 * and it is over in minutes. A second one beside it would be the same round.
 */
export function isLoneRound(store: Store, projectId: string): boolean {
  const last = workOf(store, "pitch", projectId).at(-1);
  return isGoing(last) && last.input.run === undefined;
}

/** What they wrote stays. Where there is a script already, they only write, and nothing goes on into it by itself. */
export async function writeAgain(store: Store, projectId: string): Promise<void> {
  if (isLoneRound(store, projectId)) return;
  const run = runNow(store, projectId);
  if (run && (run.state === "going" || run.state === "waiting")) await stopRun(store, run.id);
  const isFirst = scenesOf(store, projectId).length === 0;
  if (isFirst) startRun(store, projectId);
  else startWriters(store, projectId);
  go(isFirst ? projectHref(projectId, {}, "board") : projectHref(projectId, { view: "pitches" }, "write"));
}

export function leaveIt(store: Store, projectId: string): void {
  keep(leftName(projectId), ideaMark(store.get("project", projectId)?.data.idea));
  store.replica.poke();
}

/** Whether they are at it right now. */
export const isWriting = (store: Store, projectId: string): boolean => isGoing(workOf(store, "pitch", projectId).at(-1));
