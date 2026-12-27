import { compareRank, fxHashIn, type Kind } from "../protocol";
import type { Media } from "./film";
import { newestOf, waitsForPick } from "./takes";
import type { AssetData, Entity, EntityOf, FilmKind } from "./types";

type Tables = { [K in FilmKind]: Map<string, EntityOf<K>> };

/** Live entities by kind and id. */
export class EntityIndex {
  private readonly tables: Tables = {
    project: new Map(),
    scene: new Map(),
    beat: new Map(),
    shot: new Map(),
    take: new Map(),
    asset: new Map(),
    cut: new Map(),
    character: new Map(),
    job: new Map(),
    brand: new Map(),
    campaign: new Map(),
  };

  private newest: Map<string, EntityOf<"take"> | undefined> | undefined;
  private stills: Map<string, EntityOf<"take">> | undefined;

  constructor(entities: Iterable<Entity>) {
    for (const entity of entities) if (!entity.deleted) this.add(entity);
  }

  get<K extends Kind>(kind: K, id: string | undefined): EntityOf<K> | undefined {
    const table = (this.tables as Partial<Record<Kind, Map<string, EntityOf<Kind>>>>)[kind];
    return id === undefined ? undefined : (table?.get(id) as EntityOf<K> | undefined);
  }

  all<K extends FilmKind>(kind: K): EntityOf<K>[] {
    return [...this.tables[kind].values()];
  }

  /** For `kitOf`, which asks the page's store the same way. */
  list = <K extends Kind>(kind: K): EntityOf<K>[] => (kind in this.tables ? ([...this.tables[kind as FilmKind].values()] as EntityOf<Kind>[] as EntityOf<K>[]) : []);

  /** Entities with an `order` rank, sorted by bytes, then by id so ties are stable. */
  ordered<K extends "scene" | "beat" | "shot">(kind: K): EntityOf<K>[] {
    return this.all(kind).sort(
      (a, b) => compareRank(a.data.order, b.data.order) || compareRank(a.id, b.id),
    );
  }

  /** The latest take of a shot that can be watched and wasn't turned down. */
  newestTake(shotId: string): EntityOf<"take"> | undefined {
    if (!this.newest) {
      const byShot = new Map<string, EntityOf<"take">[]>();
      for (const take of this.all("take")) {
        const takes = byShot.get(take.data.shotId);
        if (takes) takes.push(take);
        else byShot.set(take.data.shotId, [take]);
      }
      this.newest = new Map([...byShot].map(([id, takes]) => [id, newestOf(takes)]));
    }
    return this.newest.get(shotId);
  }

  /** The latest one that is a still, whatever was shot since. */
  newestStill(shotId: string): EntityOf<"take"> | undefined {
    this.stills ??= new Map(
      this.all("take")
        .filter((take) => (take.data.status === "ready" || take.data.status === "picked") && !waitsForPick(take) && this.asset(take.data.assetId)?.media === "image")
        .sort((a, b) => a.data.number - b.data.number)
        .map((take) => [take.data.shotId, take]),
    );
    return this.stills.get(shotId);
  }

  asset(id: string | undefined): AssetData | undefined {
    return this.get("asset", id)?.data;
  }

  private add(entity: Entity): void {
    const { tables } = this;
    if (entity.kind === "project") tables.project.set(entity.id, entity);
    else if (entity.kind === "scene") tables.scene.set(entity.id, entity);
    else if (entity.kind === "beat") tables.beat.set(entity.id, entity);
    else if (entity.kind === "shot") tables.shot.set(entity.id, entity);
    else if (entity.kind === "take") tables.take.set(entity.id, entity);
    else if (entity.kind === "asset") tables.asset.set(entity.id, entity);
    else if (entity.kind === "cut") tables.cut.set(entity.id, entity);
    else if (entity.kind === "character") tables.character.set(entity.id, entity);
    else if (entity.kind === "job") tables.job.set(entity.id, entity);
    else if (entity.kind === "brand") tables.brand.set(entity.id, entity);
    else if (entity.kind === "campaign") tables.campaign.set(entity.id, entity);
  }
}

export function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/** Collects the facts the player needs about each asset a film touches. */
export class MediaTable {
  readonly media: Record<string, Media> = {};
  // Spelled out, because Node strips types and cannot run parameter properties.
  private readonly index: EntityIndex;

  constructor(index: EntityIndex) {
    this.index = index;
  }

  /** Returns the id when the asset exists and is one of the wanted kinds. */
  use(id: string | undefined, ...kinds: AssetData["media"][]): string | undefined {
    const asset = this.index.asset(id);
    if (!id || !asset || !kinds.includes(asset.media)) return undefined;
    // The server never gives out a silent-only original. Until it has a silent copy, it is not here.
    if (asset.silentOnly && !asset.derived.proxy) return undefined;
    this.media[id] ??= toMedia(asset);
    return id;
  }
}

function toMedia(asset: AssetData): Media {
  const { sha256, mime, media, frames, fps, width, height } = asset;
  const { poster, proxy, peaks, sound } = asset.derived;
  const fxStackHash = fxHashIn(asset.tags);
  return {
    sha256,
    mime,
    media,
    ...(frames !== undefined && { frames }),
    ...(fps !== undefined && { fps }),
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
    ...(poster !== undefined && { poster }),
    ...(proxy !== undefined && { proxy }),
    ...(peaks !== undefined && { peaks }),
    ...(sound !== undefined && { sound }),
    ...(fxStackHash !== undefined && { fxStackHash }),
  };
}
