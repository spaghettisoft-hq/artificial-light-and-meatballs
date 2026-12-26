import { isGoing, startWork, workOf } from "../crew/jobs";
import { newId } from "../protocol";
import type { Store } from "../store";
import { type Shot, shotsOf } from "../story/read";
import { nextToDraw } from "./drawing";
import { peopleIn } from "./read";
import { castShots, suggestShots } from "./shots";
import { drawable, drawingsFor, undrawn } from "./stills";

/**
 * Draws every scene that has no picture, as one run. What he changes meanwhile is in the drawings that come
 * after it. A scene without shots gets them, because a drawing is a take of one.
 */
export const drawRest = (store: Store, projectId: string): void => draw(store, projectId, store.settings.now.drawingsAtOnce);

/**
 * Goes on with the scenes that waited for somebody new, once he has said yes to them or made them an extra. Drawings
 * that are still going start the next one themselves, so this only adds what is missing to as many as he set.
 */
export function drawWaiting(store: Store, projectId: string): void {
  // Also those that the studio hasn't heard of, as when he says yes to two people at once.
  const going = shotsGoing(store, projectId);
  // One that only draws some scenes never comes to these.
  const elsewhere = workOf(store, "draw", projectId).filter((work) => isGoing(work) && Array.isArray(work.input.sceneIds)).length;
  const free = store.settings.now.drawingsAtOnce - (going.length - elsewhere);
  if (free > 0 && nextToDraw(store, projectId, "", new Set(going))) draw(store, projectId, free);
}

function draw(store: Store, projectId: string, most: number): void {
  const run = newId();
  const bare = undrawn(store, projectId).filter((scene) => shotsOf(store, scene).length === 0);
  if (bare.length > 0) suggestShots(store, bare);
  // The studio checks everybody who is in the shot, so they have to be in it.
  castShots(store, undrawn(store, projectId).flatMap((scene) => shotsOf(store, scene)[0] ?? []));
  const next = (passed: readonly string[]) => nextToDraw(store, projectId, run, new Set(passed));
  const going = shotsGoing(store, projectId);
  const blocked = undrawn(store, projectId).flatMap((scene) => shotsOf(store, scene)[0] ?? []).filter((shot) => isBlocked(store, shot)).map(({ id }) => id);
  const first: Shot[] = [];
  // As many as he set. Each starts the next one when it is done.
  while (first.length < most) {
    const shot = next([...blocked, ...going, ...first.map(({ id }) => id)]);
    if (!shot) break;
    first.push(shot);
  }
  // A scene can wait for the first still of its set, which is in a scene that has a picture. The run goes on from there.
  const waiting = undrawn(store, projectId).flatMap((scene) => shotsOf(store, scene)[0] ?? []).filter((shot) => !first.includes(shot) && !going.includes(shot.id));
  const { shots: ready, why } = drawable(store, projectId, waiting);
  for (const shot of ready) if (first.length < most && !waiting.includes(shot) && !first.includes(shot)) first.push(shot);
  if (first.length === 0 && why) store.say(why);
  // With nobody else left, the studio says why not.
  const only = first.length === 0 && !why ? next(going) : undefined;
  if (only) first.push(only);
  for (const drawing of drawingsFor(store, projectId, first, first.map(() => newId()))) startWork(store, "draw", projectId, { ...drawing, run });
}

const shotsGoing = (store: Store, projectId: string): string[] => workOf(store, "draw", projectId).filter(isGoing).map(({ input }) => String(input.shotId));

const isBlocked = (store: Store, shot: Shot): boolean => peopleIn(store, shot).some(({ data }) => data.likeness === "blocked");
