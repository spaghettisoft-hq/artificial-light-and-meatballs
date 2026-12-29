import { digest } from "../media/digest";
import type { EntityOf } from "../protocol";
import type { Onboarding } from "../protocol/settings";
import { idFrom } from "../protocol/uuid";
import { RequestError, same, settled, type Store } from "../store";
import { ranksAt } from "../story/order";
import { isLocked, scenesOf } from "../story/read";
import { addScene } from "../story/scenes";
import { begin, factsOf, STARTER } from "./flow";
import callPicture from "./frames/call.webp";
import knockPicture from "./frames/knock.webp";
import launchPicture from "./frames/launch.webp";

/** What a page can show with no help from FFmpeg, which may still be on its way. */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export const STARTER_PICTURE_NAME = "The call.webp";

/** The rest of "Are You Eating?", ready to append locally with zero LLM or media spend. */
export const SAMPLE_SCENES = [
  {
    key: "launch" as const,
    title: "Launch",
    action: "A red cooking pot blasts off through the tiled roof of Nonna’s Tuscan kitchen at dusk.",
    line: "Three. Two. Basta.",
    file: "Launch.webp",
    src: launchPicture,
    frames: 72,
  },
  {
    key: "knock" as const,
    title: "The knock",
    action: "Outside the spacecraft porthole, a floating mason jar holds a hot meatball with a fresh basil leaf.",
    line: "…Nonna?",
    file: "The knock.webp",
    src: knockPicture,
    frames: 72,
  },
] as const;

const MAX_SAMPLE_GENERATIONS = 64;

const sampleIdsOf = (projectId: string, generation: number) => {
  const suffix = generation === 0 ? "" : ` ${generation}`;
  return {
    change: idFrom(`${projectId} sample scenes${suffix}`),
    scenes: [
      { scene: idFrom(`${projectId} sample scene 2${suffix}`), beat: idFrom(`${projectId} sample beat 2${suffix}`) },
      { scene: idFrom(`${projectId} sample scene 3${suffix}`), beat: idFrom(`${projectId} sample beat 3${suffix}`) },
    ] as const,
  };
};

/** Everything in a first film has an id that comes from the film's own, so making it twice makes it once. */
export const idsOf = (projectId: string) => ({
  scene: idFrom(`${projectId} first scene`),
  beat: idFrom(`${projectId} first line`),
  change: idFrom(`${projectId} first film`),
  sample: sampleIdsOf(projectId, 0),
});

/** Writes down where they are, and says whether the studio has it. */
export async function keepPlace(store: Store, onboarding: Onboarding): Promise<boolean> {
  const isThere = () => same(store.settings.told?.onboarding, onboarding);
  if (isThere()) return true;
  store.settings.change({ onboarding });
  // One that didn't arrive goes back to what it was.
  await settled(store, () => isThere() || !same(store.settings.now.onboarding, onboarding));
  return isThere();
}

type Made = {
  projectId: string;
  /** It was there before this. They may have taken out its picture, or every scene. */
  wasThere: boolean;
};

const making = new WeakMap<Store, Promise<string | null>>();

/**
 * The first film with a picture in it, made if it isn't there. Its id is written down before anything is made under
 * it, so a crash at any point is picked up by asking again. Null when the studio can't be reached, and then nothing
 * was made.
 */
export function startFilm(store: Store): Promise<string | null> {
  const now = making.get(store) ?? wholeFilm(store).finally(() => making.delete(store));
  making.set(store, now);
  return now;
}

/** After a crash between writing the id down and making the film. One that was there and was deleted stays deleted. */
export async function resumeFilm(store: Store): Promise<void> {
  const saved = store.settings.told?.onboarding;
  if (saved?.status !== "open" || store.get("project", saved.projectId)) return;
  if ((await wasThere(store, saved.projectId)) === false) await startFilm(store);
}

async function wholeFilm(store: Store): Promise<string | null> {
  const made = await makeFilm(store);
  if (!made) return null;
  const { projectId } = made;
  const hasPicture = () => factsOf(store, projectId).hasPicture;
  if (!made.wasThere || hasPicture()) return projectId;
  const frameAssetId = await bringAsset(store, callPicture, STARTER_PICTURE_NAME);
  if (!frameAssetId) return null;
  // Another window may have been faster.
  if (hasPicture()) return projectId;
  const scene = openScene(store, projectId);
  if (scene) store.change("Set picture", (tx) => tx.patch("scene", scene.id, { frameAssetId }));
  else addFirstScene(store, projectId, frameAssetId);
  return projectId;
}

/** The first scene that takes a picture. An approved one stays as it is. */
const openScene = (store: Store, projectId: string) => scenesOf(store, projectId).find((scene) => !isLocked(scene));

/** In place of one they deleted. The studio never uses an id twice, so it gets one of its own. */
const addFirstScene = (store: Store, projectId: string, frameAssetId?: string): string =>
  addScene(
    store,
    projectId,
    scenesOf(store, projectId).length,
    { line: STARTER.line, advance: { type: "frames", frames: STARTER.frames } },
    frameAssetId ? { title: STARTER.sceneTitle, action: STARTER.action, frameAssetId } : { title: "", action: "" },
  ).sceneId;

/** All of a film that is there has to be on this device, or it would look as if its scenes were gone. */
async function whenWhole(store: Store, projectId: string): Promise<Made | null> {
  const isWhole = () => store.hasProject(projectId);
  await settled(store, isWhole);
  return isWhole() ? { projectId, wasThere: true } : unreachable(store);
}

async function makeFilm(store: Store, { ownPicture = false }: { ownPicture?: boolean } = {}): Promise<Made | null> {
  let saved = store.settings.now.onboarding ?? begin();
  if (!store.get("project", saved.projectId)) {
    const isGone = await wasThere(store, saved.projectId);
    if (isGone === null) return unreachable(store);
    // The studio never uses an id twice.
    if (isGone) saved = begin();
  }
  const { projectId } = saved;
  if (!(await keepPlace(store, { ...saved, status: "open" }))) return null;
  if (store.get("project", projectId)) return whenWhole(store, projectId);
  const frameAssetId = await bringAsset(store, callPicture, STARTER_PICTURE_NAME);
  if (!frameAssetId) return null;
  if (store.get("project", projectId)) return whenWhole(store, projectId);
  const { scene, beat, change } = idsOf(projectId);
  store.change("Start your first film", (tx) => {
    tx.create("project", { id: projectId, projectId: null, data: { type: "commercial", title: ownPicture ? "My first film" : STARTER.title, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } });
    tx.create("scene", { id: scene, projectId, data: { order: "a0", title: ownPicture ? "" : STARTER.sceneTitle, status: "open", action: ownPicture ? "" : STARTER.action, sound: "", frameAssetId } });
    tx.create("beat", { id: beat, projectId, data: { sceneId: scene, order: "a0", line: STARTER.line, action: "", advance: { type: "frames", frames: STARTER.frames }, gapFrames: 0, alternates: [] } });
  }, change);
  return { projectId, wasThere: false };
}

type HistoryState = "never" | "live" | "deleted";

const addingSamples = new WeakMap<Store, Promise<boolean>>();

/**
 * Appends Scenes 2 and 3 of "Are You Eating?" locally with cleared frames and zero LLM calls.
 * Each attempt picks the next unused deterministic generation (via one atomic sync snapshot and
 * one anchor history check) so concurrent windows stay idempotent on both first add and retries after undo.
 */
export function addSampleScenes(store: Store, projectId: string, { signal }: { signal?: AbortSignal } = {}): Promise<boolean> {
  const existing = addingSamples.get(store);
  if (existing) return existing;
  const run = doAddSampleScenes(store, projectId, signal).finally(() => addingSamples.delete(store));
  addingSamples.set(store, run);
  return run;
}

async function doAddSampleScenes(store: Store, projectId: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted || !store.get("project", projectId)) return false;
  const hasSpecLocally = (spec: (typeof SAMPLE_SCENES)[number]): boolean =>
    scenesOf(store, projectId).some((scene) => scene.data.title === spec.title);
  const hasAllLocally = (): boolean => SAMPLE_SCENES.every(hasSpecLocally);
  if (hasAllLocally()) return true;

  const assetIds = await Promise.all(SAMPLE_SCENES.map(({ src, file }) => bringAsset(store, src, file, signal)));
  if (signal?.aborted || !store.get("project", projectId)) return false;
  if (assetIds.some((id) => !id)) return false;
  if (hasAllLocally()) return true;

  let snapshot: Awaited<ReturnType<Store["api"]["sync"]>>;
  try {
    snapshot = await store.api.sync({ project: projectId });
  } catch {
    if (signal?.aborted) return false;
    unreachable(store);
    return false;
  }
  if (signal?.aborted || !store.get("project", projectId)) return false;

  const serverScenes = snapshot.entities.filter((entity): entity is EntityOf<"scene"> => entity.kind === "scene" && !entity.deleted);
  const serverHasUnremoved = (spec: (typeof SAMPLE_SCENES)[number]): boolean =>
    serverScenes.some((scene) => {
      if (scene.data.title !== spec.title) return false;
      const locallyRemoved = store.get("scene", scene.id) === undefined && store.replica.serverCopy(scene.id) !== undefined;
      return !locallyRemoved;
    });

  if (SAMPLE_SCENES.every(serverHasUnremoved)) {
    await settled(store, () => Boolean(signal?.aborted) || hasAllLocally());
    return !signal?.aborted;
  }

  const missingIndexes: number[] = [];
  for (let index = 0; index < SAMPLE_SCENES.length; index++) {
    const spec = SAMPLE_SCENES[index];
    if (spec && !hasSpecLocally(spec) && !serverHasUnremoved(spec)) missingIndexes.push(index);
  }
  const anchorIndex = missingIndexes[0];
  if (anchorIndex === undefined) {
    await settled(store, () => Boolean(signal?.aborted) || hasAllLocally());
    return !signal?.aborted;
  }

  let chosen: ReturnType<typeof sampleIdsOf> | null = null;
  for (let generation = 0; generation < MAX_SAMPLE_GENERATIONS; generation++) {
    const candidate = sampleIdsOf(projectId, generation);
    const locallyUsed =
      store.isTakenBack(candidate.change) ||
      candidate.scenes.some(({ scene }) => store.replica.serverCopy(scene) !== undefined);
    if (locallyUsed) continue;

    const anchor = candidate.scenes[anchorIndex];
    if (!anchor) return false;
    const state = await entityState(store, anchor.scene);
    if (signal?.aborted || !store.get("project", projectId)) return false;
    if (state === null) {
      unreachable(store);
      return false;
    }
    if (state === "live") {
      await settled(store, () => Boolean(signal?.aborted) || hasAllLocally());
      return !signal?.aborted;
    }
    if (state === "never") {
      chosen = candidate;
      break;
    }
  }

  if (!chosen) {
    unreachable(store);
    return false;
  }
  if (hasAllLocally()) return true;

  const existing = scenesOf(store, projectId);
  const missing: { spec: (typeof SAMPLE_SCENES)[number]; ids: (typeof chosen.scenes)[number]; frameAssetId: string }[] = [];
  for (const index of missingIndexes) {
    const spec = SAMPLE_SCENES[index];
    const ids = chosen.scenes[index];
    const frameAssetId = assetIds[index];
    if (!spec || !ids || !frameAssetId) return false;
    if (!hasSpecLocally(spec)) missing.push({ spec, ids, frameAssetId });
  }
  if (missing.length === 0) return true;

  const orders = ranksAt(existing.map(({ data }) => data.order), existing.length, missing.length);
  store.change(
    "Add sample scenes",
    (tx) => {
      missing.forEach(({ spec, ids, frameAssetId }, index) => {
        const order = orders[index];
        if (!order) return;
        tx.create("scene", { id: ids.scene, projectId, data: { order, title: spec.title, status: "open", action: spec.action, sound: "", frameAssetId } });
        tx.create("beat", { id: ids.beat, projectId, data: { sceneId: ids.scene, order: "a0", line: spec.line, action: "", advance: { type: "frames", frames: spec.frames }, gapFrames: 0, alternates: [] } });
      });
    },
    chosen.change,
  );
  return true;
}

/** Whether the studio had this entity once, and whether it is still live there. Null when it can't be asked. */
async function entityState(store: Store, id: string): Promise<HistoryState | null> {
  try {
    const entries = await store.api.history(id);
    if (entries.length === 0) return "never";
    return entries[0]?.after === null ? "deleted" : "live";
  } catch {
    return null;
  }
}

/** Whether the studio had this film once. Null when it can't be asked. */
const wasThere = (store: Store, projectId: string): Promise<boolean | null> => store.api.history(projectId).then((entries) => entries.length > 0, () => null);

function unreachable(store: Store): null {
  store.say("The studio can’t be reached, so your film isn’t there yet. Try it again in a moment.");
  return null;
}

/** Checks for the RIFF....WEBP container header so an error page or fallback HTML is never uploaded as a frame. */
const isWebp = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 12 &&
  bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
  bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;

/** The studio keeps equal files once, so sending it again only asks for its id. */
async function bringAsset(store: Store, url: string, name: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(url, signal ? { signal } : undefined);
    if (!response.ok) throw new Error(`Could not load ${name} (${response.status}).`);
    const file = await response.blob();
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (!isWebp(head)) throw new Error(`${name} is not a WebP image.`);
    const sha256 = await digest(file, () => undefined);
    const about = { sha256, name, mime: "image/webp", workspace: "studio", silentOnly: false, rights: "cleared" } as const;
    const id = await store.api.upload(file, about, signal ? { signal } : undefined);
    if (signal?.aborted) return null;
    await settled(store, () => store.get("asset", id) !== undefined || Boolean(signal?.aborted));
    return signal?.aborted ? null : id;
  } catch (error) {
    if (signal?.aborted) return null;
    if (error instanceof RequestError) store.say(error.message);
    else unreachable(store);
    return null;
  }
}

/**
 * Puts a picture of theirs in the first scene, and says whether it is there. The file is on this device before it is
 * sent, so after a crash it still arrives.
 */
export async function bringPicture(store: Store, file: File): Promise<boolean> {
  if (!PICTURE_TYPES.some((type) => type === file.type)) {
    store.say("Use a PNG, a JPEG or a WebP picture here. Everything else can come later.");
    return false;
  }
  // A film that is there gets theirs only, and not the starter picture first.
  const made = await makeFilm(store, { ownPicture: true });
  if (!made) return false;
  const { projectId } = made;
  const sceneId = openScene(store, projectId)?.id ?? addFirstScene(store, projectId);
  const before = store.get("scene", sceneId)?.data.frameAssetId;
  await store.uploads.add([file], { projectId, silentOnly: false, goal: { to: "frame", sceneId } });
  const isIn = () => store.get("scene", sceneId)?.data.frameAssetId !== before;
  await settled(store, () => isIn() || !store.uploads.waitingFor(projectId).some(({ goal }) => goal?.to === "frame" && goal.sceneId === sceneId));
  return isIn();
}
