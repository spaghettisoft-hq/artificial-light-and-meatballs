import type { Entity } from "../protocol";

/**
 * What a picture from these scenes answers for besides its own files: the scenes, their lines and shots, and
 * everybody in them. The server follows `madeFrom` to each, so nobody's likeness gets lost on the way.
 */
export function sourcesIn(entities: readonly Entity[], scenes: ReadonlySet<string>): string[] {
  const inside = entities.flatMap((one): string[] => {
    if (one.kind === "scene" && scenes.has(one.id)) return [one.id];
    if (one.kind === "beat" && scenes.has(one.data.sceneId)) return [one.id, ...(one.data.characterId ? [one.data.characterId] : [])];
    return one.kind === "shot" && scenes.has(one.data.sceneId) ? [one.id, ...one.data.characterIds] : [];
  });
  return [...new Set(inside)];
}
