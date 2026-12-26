import type { Entity, EntityOf } from "../protocol";
import { projectHref } from "../shell/router";
import type { Store } from "../store";

/** One place a file is used. */
export type Use = { key: string; where: string; what: string; href: string; projectId: string | null };

export type Uses = { of: (assetId: string) => readonly Use[]; inProject: (projectId: string) => ReadonlySet<string> };

const KINDS = ["project", "scene", "beat", "shot", "take", "cut", "reference", "character", "set", "brand"] as const;

let last: { store: Store; lists: readonly (readonly Entity[])[]; uses: Uses } | null = null;

/** Every file and where it is used. Lists keep their identity until something in them changes, so this is made once. */
export function usesIn(store: Store): Uses {
  // TypeScript does not split a list over a union of kinds into a union of lists.
  const lists = KINDS.map((kind) => store.list(kind) as readonly Entity[]);
  if (last?.store === store && lists.every((list, index) => list === last?.lists[index])) return last.uses;
  const uses = index(store, lists.flat());
  last = { store, lists, uses };
  return uses;
}

const NONE: ReadonlySet<string> = new Set();

function index(store: Store, entities: readonly Entity[]): Uses {
  const byAsset = new Map<string, Use[]>();
  const byProject = new Map<string, Set<string>>();
  const add = (assetId: string | undefined, use: Use) => {
    if (!assetId) return;
    const known = byAsset.get(assetId) ?? [];
    // A clip cut into six pieces is one use of that cut.
    if (!known.some(({ key }) => key === use.key)) known.push(use);
    byAsset.set(assetId, known);
    if (!use.projectId) return;
    const files = byProject.get(use.projectId) ?? new Set();
    byProject.set(use.projectId, files.add(assetId));
  };
  for (const entity of entities) {
    const use = describe(store, entity);
    for (const id of filesOf(entity)) add(id, use);
  }
  return { of: (id) => byAsset.get(id) ?? [], inProject: (id) => byProject.get(id) ?? NONE };
}

function filesOf({ kind, data }: Entity): (string | undefined)[] {
  switch (kind) {
    case "project":
      return [data.coverAssetId];
    case "scene":
      return [data.frameAssetId];
    case "beat":
      return [data.frameAssetId, data.voiceAssetId];
    case "shot":
      return data.videoReferenceAssetIds ?? [];
    case "take":
      return [data.assetId, ...data.recipe.referenceAssetIds];
    case "cut":
      return [
        data.renderAssetId,
        ...data.sections.map((section) => (section.type === "card" ? undefined : section.assetId)),
        ...data.mix.tracks.flatMap((track) => track.clips.map((clip) => clip.assetId)),
        ...data.mix.scores.map((score) => score.assetId),
      ];
    case "reference":
      return [data.assetId];
    case "character":
      return [
        ...data.referenceAssetIds,
        ...(data.sheet ?? []).flatMap((place) => [place.assetId, ...place.candidateIds]),
        ...(data.recipes ?? []).flatMap((recipe) => [...recipe.referenceAssetIds, recipe.proofAssetId]),
      ];
    case "set":
      return [...data.referenceAssetIds, data.emptyAssetId];
    case "brand":
      return [...data.logoAssetIds, ...data.sonicAssetIds, ...(data.productAssetIds ?? []), ...(data.lookAssetIds ?? []), ...data.endCards.map((card) => ("assetId" in card ? card.assetId : undefined))];
    default:
      return [];
  }
}

function describe(store: Store, entity: Entity): Use {
  const { id: key, projectId } = entity;
  const title = store.get("project", projectId)?.data.title ?? "";
  const inside = (what: string, at: Parameters<typeof projectHref>[1] = {}): Use => ({
    key,
    where: title,
    what,
    href: projectHref(projectId ?? "", at),
    projectId,
  });
  const sceneTitle = (id: string | undefined) => store.get("scene", id)?.data.title ?? "";
  switch (entity.kind) {
    case "project":
      return { key, where: entity.data.title, what: "Cover", href: projectHref(key), projectId: key };
    case "scene":
      return inside(entity.data.title, { scene: key });
    case "beat":
      return inside(sceneTitle(entity.data.sceneId), { scene: entity.data.sceneId, beat: key });
    case "shot":
      return inside(entity.data.title || "Shot", { scene: entity.data.sceneId, shot: key });
    case "take": {
      const shot = store.get("shot", entity.data.shotId);
      const at = { ...(shot && { scene: shot.data.sceneId, shot: shot.id }) };
      return inside(`${shot?.data.title || "Shot"}, take ${entity.data.number}`, at);
    }
    case "cut":
      return inside(entity.data.name, { cut: key });
    case "character":
      return { key, where: entity.data.name, what: "Cast", href: `/cast/${key}`, projectId };
    case "set":
      return { key, where: entity.data.name, what: "Sets", href: `/sets/${key}`, projectId };
    case "brand":
      return { key, where: entity.data.name, what: `Brand kit ${entity.data.version}`, href: `/products/${key}`, projectId };
    default:
      return inside("References");
  }
}

/** The take that made a file, for its price and its model. */
export const takeOf = (store: Store, assetId: string): EntityOf<"take"> | undefined =>
  store.list("take").find(({ data }) => data.assetId === assetId);
