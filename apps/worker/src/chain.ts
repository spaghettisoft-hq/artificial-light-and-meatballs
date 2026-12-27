import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { freeDrawings, hasPicture, hasPictureInIt, nextToDraw, waitsFor } from "../../web/src/production/drawing.ts";
import { canBeDrawnEmpty, placePicture } from "../../web/src/production/place-picture.ts";
import { placeOf } from "../../web/src/production/read.ts";
import { type JobInputs, type JobType, parseEntities } from "../../web/src/protocol/index.ts";
import { scenesOf, shotsOf } from "../../web/src/story/read.ts";
import { Away, backoff, Refused } from "./http.ts";
import type { JobContext } from "./job.ts";
import { log } from "./log.ts";
import { Reading } from "./reading.ts";
import { Snapshot } from "./snapshot.ts";
import { idFrom } from "./writes.ts";

const answer = z.object({ entities: z.array(z.unknown()) });

/**
 * Nobody else starts the next step, so it is tried for as long as the job is ours. When the studio was away
 * for so long that the job is handed out again, whoever has it then starts the step.
 */
async function insist<T>(signal: AbortSignal, step: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await step();
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Away)) throw error;
      log("the next step waits for the studio", { error: error.message });
      await sleep(backoff(tries), undefined, { signal });
    }
  }
}

/** How the studio is set, as it came in the job. A run keeps what it started with, so it goes on exactly as it is. */
export const settings = z.optional(z.record(z.string(), z.unknown()));
type Settings = z.infer<typeof settings>;

/** A server from before there were settings, such as after a rollback, takes a drawing only without them. */
const isBeforeSettings = (error: unknown, type: JobType): boolean => type === "draw" && error instanceof Refused && error.status === 422 && error.message.includes("unknown field `settings`");

/** What the jobs of one run have in common. */
export type Going = {
  run: string;
  settings?: Settings;
  /** The only scenes this run draws. Without them it is every scene that has no picture. */
  sceneIds?: readonly string[] | undefined;
};

/** What came of a step: it is on its way because of us, it was there already, or the director stopped the run. */
type Started = "new" | "known" | "stopped";

/**
 * Starts the next job of a run, from an idea to a drawn storyboard. Its id comes from the run and the step, so
 * a job that runs again after a crash finds what it started before.
 */
export async function follow<T extends JobType>({ http, projectId, signal }: JobContext, { run, settings: set }: Going, step: string, type: T, input: JobInputs[T]): Promise<Started> {
  const json = { id: idFrom(run, step), type, projectId, input: { ...input, run } };
  const send = (more: { settings?: NonNullable<Settings> }) =>
    insist(signal, () => http.json(answer, "/api/jobs", { method: "POST", json: { ...json, input: { ...json.input, ...more } }, signal }));
  try {
    const { entities } = await send({ ...(set && { settings: set }) }).catch((error: unknown) => {
      if (!set || !isBeforeSettings(error, type)) throw error;
      return send({});
    });
    // ALM answers a repeat with the job as it is by now. A drawing's take only comes along the first time.
    return type !== "draw" || parseEntities(entities).some(({ kind }) => kind === "take") ? "new" : "known";
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.code === "run_stopped") return "stopped";
    // Asked for before, with the words of that moment.
    if (error.code === "id_reused") return "known";
    throw error;
  }
}

/**
 * Has the places drawn whose scenes all wait for somebody new, in the order of the film. He looks at the sketches
 * meanwhile, and a scene can begin with its people as soon as he says yes. Every other place is drawn with its first scene.
 */
export async function drawPlaces(ctx: JobContext, { run, settings: set, sceneIds }: Going): Promise<void> {
  const { http, projectId, signal } = ctx;
  if (!projectId) return;
  const now = new Reading((await insist(signal, () => Snapshot.read(http, projectId, signal))).all);
  const first = scenesOf(now, projectId).filter(({ id }) => sceneIds?.includes(id) ?? true).flatMap((scene) => (hasPicture(now, scene) || !hasPictureInIt(now, scene) ? [] : shotsOf(now, scene).slice(0, 1)));
  const waits = (shot: (typeof first)[number]): boolean => waitsFor(now, shot).length > 0;
  const soon = new Set(first.filter((shot) => !waits(shot)).map((shot) => placeOf(now, shot)?.id));
  const places = new Map(first.filter(waits).flatMap((shot) => placeOf(now, shot) ?? []).map((place) => [place.id, place]));
  for (const place of places.values()) {
    if (soon.has(place.id) || !canBeDrawnEmpty(place) || placePicture(now, place)) continue;
    await follow(ctx, { run, settings: set }, `place/${place.id}`, "place", { setId: place.id }).catch((error: unknown) => {
      signal.throwIfAborted();
      // Then it is drawn with its first scene.
      log("a place isn't drawn ahead", { run, place: place.id, error: error instanceof Error ? error.message : String(error) });
    });
  }
}

/** More tries than a film has scenes. */
const MOST_TRIES = 200;

/**
 * Starts one more drawing of a run, if there is a scene left. It looks at the film as it is now, so what the director
 * changed since is in it. Each drawing calls this at its end, so as many go on at a time as were started. A run
 * that is only for some scenes hands those on, so no drawing of it ever goes on to another one.
 */
export async function drawNext(ctx: JobContext, going: Going): Promise<void> {
  const { run, sceneIds } = going;
  const { http, projectId, signal } = ctx;
  if (!projectId) return;
  const only = sceneIds && new Set(sceneIds);
  const refused = new Set<string>();
  for (let tries = 0; tries < MOST_TRIES; tries++) {
    const now = new Reading((await insist(signal, () => Snapshot.read(http, projectId, signal))).all);
    const shot = nextToDraw(now, projectId, run, refused, only);
    const [drawing] = shot ? freeDrawings(now, projectId, [shot], [idFrom(run, `take/${shot.id}`)]) : [];
    if (!shot) return;
    if (!drawing) {
      refused.add(shot.id);
      continue;
    }
    try {
      // Another drawing that ended in the same moment may have taken this one. Then there is a next one.
      if ((await follow(ctx, going, `draw/${drawing.shotId}`, "draw", { ...drawing, ...(sceneIds && { sceneIds: [...sceneIds] }) })) !== "known") return;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      // Such as somebody he blocked. The others go on, and the page says why when he asks for this one.
      log("a scene can't be drawn", { run, shot: drawing.shotId, why: error.message });
      refused.add(drawing.shotId);
    }
  }
}
