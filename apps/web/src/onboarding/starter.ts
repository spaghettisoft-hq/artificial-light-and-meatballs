import { digest } from "../media/digest";
import type { Onboarding } from "../protocol/settings";
import { idFrom } from "../protocol/uuid";
import { RequestError, same, settled, type Store } from "../store";
import { isLocked, scenesOf } from "../story/read";
import { addScene } from "../story/scenes";
import { begin, factsOf, STARTER } from "./flow";
import picture from "./starter.webp";

/** What a page can show with no help from FFmpeg, which may still be on its way. */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** Everything in a first film has an id that comes from the film's own, so making it twice makes it once. */
export const idsOf = (projectId: string) => ({
  scene: idFrom(`${projectId} first scene`),
  beat: idFrom(`${projectId} first line`),
  change: idFrom(`${projectId} first film`),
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
  const frameAssetId = await bringStarter(store);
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
  addScene(store, projectId, scenesOf(store, projectId).length, { line: STARTER.line, advance: { type: "frames", frames: STARTER.frames } }, frameAssetId ? { frameAssetId } : {}).sceneId;

/** All of a film that is there has to be on this device, or it would look as if its scenes were gone. */
async function whenWhole(store: Store, projectId: string): Promise<Made | null> {
  const isWhole = () => store.hasProject(projectId);
  await settled(store, isWhole);
  return isWhole() ? { projectId, wasThere: true } : unreachable(store);
}

async function makeFilm(store: Store): Promise<Made | null> {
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
  const frameAssetId = await bringStarter(store);
  if (!frameAssetId) return null;
  if (store.get("project", projectId)) return whenWhole(store, projectId);
  const { scene, beat, change } = idsOf(projectId);
  store.change("Start your first film", (tx) => {
    tx.create("project", { id: projectId, projectId: null, data: { type: "commercial", title: STARTER.title, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } });
    tx.create("scene", { id: scene, projectId, data: { order: "a0", title: "", status: "open", action: "", sound: "", frameAssetId } });
    tx.create("beat", { id: beat, projectId, data: { sceneId: scene, order: "a0", line: STARTER.line, action: "", advance: { type: "frames", frames: STARTER.frames }, gapFrames: 0, alternates: [] } });
  }, change);
  return { projectId, wasThere: false };
}

/** Whether the studio had this film once. Null when it can't be asked. */
const wasThere = (store: Store, projectId: string): Promise<boolean | null> => store.api.history(projectId).then((entries) => entries.length > 0, () => null);

function unreachable(store: Store): null {
  store.say("The studio can’t be reached, so your film isn’t there yet. Try it again in a moment.");
  return null;
}

/** The studio keeps equal files once, so sending it again only asks for its id. */
async function bringStarter(store: Store): Promise<string | null> {
  try {
    const file = await (await fetch(picture)).blob();
    const sha256 = await digest(file, () => undefined);
    const about = { sha256, name: "The last meatball.webp", mime: "image/webp", workspace: "studio", silentOnly: false, rights: "cleared" } as const;
    const id = await store.api.upload(file, about);
    await settled(store, () => store.get("asset", id) !== undefined);
    return id;
  } catch (error) {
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
  const made = await makeFilm(store);
  if (!made) return false;
  const { projectId } = made;
  const sceneId = openScene(store, projectId)?.id ?? addFirstScene(store, projectId);
  const before = store.get("scene", sceneId)?.data.frameAssetId;
  await store.uploads.add([file], { projectId, silentOnly: false, goal: { to: "frame", sceneId } });
  const isIn = () => store.get("scene", sceneId)?.data.frameAssetId !== before;
  await settled(store, () => isIn() || !store.uploads.waitingFor(projectId).some(({ goal }) => goal?.to === "frame" && goal.sceneId === sceneId));
  return isIn();
}
