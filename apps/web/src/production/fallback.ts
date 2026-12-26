import { PROVIDERS } from "../protocol/providers";
import { hasKey } from "../settings/connections";
import type { Store } from "../store";
import type { Shot } from "../story/read";
import { clipMaterials } from "./follow";
import { elsewhere, missingFor, type Model, modelNamed, models, PROVIDER } from "./models/models";
import type { Job } from "./read";
import { secondsOf } from "./recipe";
import { standingOf } from "./standing";

/** Everybody who was tried on a finished film, and one more that follows a shot in 3D. */
const OTHERS: readonly Model[] = [...models.filter(({ id, makes, good }) => makes === "video" && (good || id === "happy_wan")), ...elsewhere];
/** "kling" of `kling4_0`, `kling_4_0_flash` and `kling/v4/image-to-video`. They look at a prompt with the same eyes. */
const familyOf = (id: string): string => /^(?:kie\/)?([a-z]+)/.exec(id)?.[1] ?? id;

/** The paid jobs of some shots and lines that a provider's filter turned down. */
export function turnedDown(store: Store, projectId: string | null, ids: Iterable<string>): Job[] {
  const wanted = new Set(ids);
  return store.list("job", projectId).filter(({ data }) => data.type === "generate" && data.paid?.moderation !== undefined && wanted.has(String(data.input.shotId ?? data.input.beatId)));
}

/**
 * Who could make a shot that a filter turned down: somebody with another filter, who can use what the shot has. Nobody in
 * a private film, because everybody who makes clips is outside. It only names one. The director asks for the price,
 * and says yes to it, before anything goes there.
 */
export function alternateFor(store: Store, shot: Shot): Model | undefined {
  const standing = standingOf(store, shot);
  if (standing.type !== "failed" || !standing.moderation || store.get("project", shot.projectId)?.data.workspace === "private") return undefined;
  const { model: last, provider } = standing.take.data.recipe;
  // A drawing that was turned down is no clip, and no clip model would help it.
  if (modelNamed(last)?.makes === "image") return undefined;
  const tried = turnedDown(store, shot.projectId, [shot.id]).flatMap(({ data }) => data.paid?.model ?? []);
  const families = new Set([last, ...tried].map(familyOf));
  const materials = clipMaterials(store, shot);
  const seconds = secondsOf(store, shot);
  const isThere = (one: Model): boolean => {
    const info = PROVIDERS.get(one.provider);
    return one.provider === PROVIDER || one.provider === provider || (info !== undefined && hasKey(store.providers.now, info));
  };
  const rank = (one: Model): number =>
    (families.has(familyOf(one.id)) ? 0 : 4) + ((one.seconds?.[1] ?? 15) >= seconds ? 2 : 0) + (materials.previs && one.accepts.video_references ? 2 : 0) + (one.provider === provider ? 0 : 1);
  return OTHERS.filter((one) => one.id !== last && !tried.includes(one.id) && isThere(one) && missingFor(one, materials) === undefined && one.id !== "intone").toSorted((a, b) => rank(b) - rank(a))[0];
}
