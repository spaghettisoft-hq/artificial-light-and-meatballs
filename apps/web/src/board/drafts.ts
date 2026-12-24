import { keepLocal, readLocal } from "../store/local";

/** Half a note to the crew, kept for each scene, so a reload or another card never takes it. */
const NOTE = "alm.tune.";
/** The last answer on a scene that he is done with. */
const SEEN = "alm.tuned.";

export const readNote = (sceneId: string): string => read(NOTE + sceneId);
/** Says whether it is on this device now. Until then, whatever he said stays where it was. */
export const keepNote = (sceneId: string, text: string): boolean => keep(NOTE + sceneId, text);
/**
 * Scenes whose note goes by itself once its last words are here. Only this page knows whether any are still
 * coming or got lost, so only this page sends it, and it is not kept. After a reload the note waits for him.
 */
export const going = new Set<string>();
export const isSeen = (sceneId: string, workId: string): boolean => read(SEEN + sceneId) === workId;
export const markSeen = (sceneId: string, workId: string): void => void keep(SEEN + sceneId, workId);

const read = (key: string): string => readLocal(key) ?? "";

function keep(key: string, text: string): boolean {
  // Otherwise it stays on the page.
  return keepLocal(key, text || null);
}
