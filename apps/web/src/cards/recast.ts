import * as z from "zod/mini";
import { actTogether } from "../crew/ask";
import { isDirected, type ScratchVoice } from "../film";
import type { Store } from "../store";
import { keepLocal, keysLocal, readLocal } from "../store/local";
import { type Beat, beatsOf, isLocked, recordingOn, type Scene, timesOf } from "../story/read";
import { jobIdFor } from "../voices/job-id";
import type { Kept } from "./note";
import { castingOf } from "./voices";

/*
 * He gave somebody another voice, and pressed "Change it there too" for the scenes he had called Ready. Those are
 * locked, so each becomes a new version: open, with the new voice, and Ready again. How it was is in its history.
 * The voices are made first, so that a scene is never open for longer than it takes to write that down.
 */

const KEY = "alm.recast.";
const wanted = z.object({
  /** Whose voice, by every key that `project.voices` has for them. */
  who: z.array(z.string()),
  sceneIds: z.array(z.string()),
  /** The change that gave them the voice. Without it there is nothing to follow. */
  changeId: z.string(),
  /** The phrase that asked for it, on the note of its scene. */
  from: z.object({ sceneId: z.string(), id: z.string() }),
  /** Scenes that were opened for it. After a crash these have to be Ready again. */
  open: z.array(z.string()),
});
export type Recast = z.infer<typeof wanted>;

const TRIES = 2;

export function recastsOf(projectId: string): Recast[] {
  try {
    return z.array(wanted).safeParse(JSON.parse(readLocal(KEY + projectId) ?? "[]")).data ?? [];
  } catch {
    return [];
  }
}
/** Films in which this has not come to its end. */
export const filmsWithRecasts = (): string[] => keysLocal(KEY).map((key) => key.slice(KEY.length));
const keepAll = (projectId: string, all: readonly Recast[]): void => void keepLocal(KEY + projectId, all.length > 0 ? JSON.stringify(all) : null);

export function askForRecast(projectId: string, kept: Kept, from: Recast["from"]): void {
  const others = recastsOf(projectId).filter(({ who }) => !who.some((key) => kept.who.includes(key)));
  keepAll(projectId, [...others, { ...kept, from, open: [] }]);
}

/** Lines of somebody in a scene that a rough voice says now. A real recording is a performance and stays, and so does a clip with its own sound. */
const linesOf = (store: Store, scene: Scene, who: readonly string[]): Beat[] =>
  beatsOf(store, scene).filter((beat) => who.includes(castingOf(store, scene.projectId ?? "").keyFor(beat)) && timesOf(store, scene.projectId ?? "").voices.has(beat.id) && !recordingOn(store, beat));

/** The sound of a line in a voice, or what became of it. */
function soundOf(store: Store, beat: Beat, voice: ScratchVoice): { assetId?: string; failures: number; isComing: boolean } {
  const text = beat.data.line.trim();
  const jobs = store.list("job", beat.projectId).filter(({ data: { type, input } }) => {
    const asked = input.voice as Partial<ScratchVoice> | undefined;
    return type === "voice" && !isDirected(input) && input.text === text && asked?.voiceId === voice.voiceId && (asked.speed ?? 1) === voice.speed;
  });
  const assetId = jobs.map(({ data }) => data.result?.assetId).find((id): id is string => typeof id === "string" && store.get("asset", id) !== undefined);
  return { ...(assetId && { assetId }), failures: jobs.filter(({ data }) => data.status === "failed").length, isComing: jobs.some(({ data }) => data.status === "queued" || data.status === "running") };
}

export type Outcome = { recast: Recast; changeIds: string[] } | { recast: Recast; why: string };

/** Takes every wish one step further. Says which ones are over. `known` has what was asked for and what is over in this page. */
export function recast(store: Store, projectId: string, known: Set<string>): Outcome[] {
  const all = recastsOf(projectId).filter(({ changeId }) => !known.has(changeId));
  const over: Outcome[] = [];
  for (const one of all) {
    if (store.isTakenBack(one.changeId)) {
      over.push({ recast: one, changeIds: [] });
      continue;
    }
    const casting = castingOf(store, projectId);
    const scenes = one.sceneIds.flatMap((id) => store.get("scene", id) ?? []);
    // One he opened himself meanwhile has the new voice already.
    const locked = scenes.filter((scene) => isLocked(scene) || one.open.includes(scene.id));
    const lines = locked.flatMap((scene) => linesOf(store, scene, one.who).map((beat) => ({ scene, beat, voice: casting.voiceFor(beat) })));
    const sounds = lines.map((line) => ({ ...line, ...soundOf(store, line.beat, line.voice) }));
    const missing = sounds.filter(({ assetId }) => !assetId);
    if (missing.length > 0 && !store.tools.speaks) {
      over.push({ recast: one, why: "Voices are turned off on this computer, so the scenes you called Ready stay as they were." });
      continue;
    }
    if (missing.some(({ failures }) => failures >= TRIES)) {
      over.push({ recast: one, why: "That voice couldn’t be made just now, so the scenes you called Ready stay as they were." });
      continue;
    }
    for (const { beat, voice, failures, isComing } of missing) if (!isComing) void askFor(store, projectId, beat.data.line.trim(), voice, failures, known);
    if (missing.length > 0) continue;
    // Killed halfway, some of it is there already.
    const ids = locked.filter((scene) => !isLocked(scene) || sounds.some((line) => line.scene === scene && line.beat.data.voiceAssetId !== line.assetId)).map(({ id }) => id);
    keepAll(projectId, recastsOf(projectId).map((each) => (each.changeId === one.changeId ? { ...each, open: ids } : each)));
    const opened = store.change("Give a Ready scene the new voice", (tx) => {
      for (const id of ids) tx.patch("scene", id, { status: "revise" });
      for (const { scene, beat, assetId } of sounds) if (assetId && ids.includes(scene.id)) tx.patch("beat", beat.id, { voiceAssetId: assetId });
    });
    // Only that. What he saw and heard of everybody else is on record since the first time.
    const closed = store.change(ids.length === 1 ? "Approve scene" : `Approve ${ids.length} scenes`, (tx) => ids.forEach((id) => tx.patch("scene", id, { status: "approved" })));
    const changeIds = [opened, closed].flatMap((id) => id ?? []);
    actTogether(store, [one.changeId, ...changeIds]);
    over.push({ recast: one, changeIds });
  }
  // What is over is forgotten once what came of it is on this device.
  if (over.length > 0) {
    const gone = new Set(over.map(({ recast: { changeId } }) => changeId));
    for (const id of gone) known.add(id);
    void store.saved().then(() => keepAll(projectId, recastsOf(projectId).filter(({ changeId }) => !gone.has(changeId))));
  }
  return over;
}

async function askFor(store: Store, projectId: string, text: string, voice: ScratchVoice, failures: number, known: Set<string>): Promise<void> {
  const id = await jobIdFor({ projectId, text, voice, attempt: failures + 1 });
  if (known.has(id) || store.get("job", id)) return;
  known.add(id);
  // Without an answer it is asked for again when the studio is back.
  await store.startJob({ id, type: "voice", projectId, input: { text, voice } }).catch(() => known.delete(id));
}
