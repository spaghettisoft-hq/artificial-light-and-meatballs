import { buildFilm } from "./build";
import type { Film } from "./film";
import { PICTURE_TRACK } from "./film";
import { EntityIndex, MediaTable } from "./index-entities";
import { clipFrames } from "./timing";
import type { Entity } from "./types";

/** The same entities with one beat's gap changed, for a live preview of a drag. */
export function withGap(entities: readonly Entity[], beatId: string, gapFrames: number): Entity[] {
  return entities.map((entity) =>
    entity.kind === "beat" && entity.id === beatId
      ? { ...entity, data: { ...entity.data, gapFrames: Math.max(0, Math.round(gapFrames)) } }
      : entity,
  );
}

/** The same entities with one beat given a set length. */
export function withLength(entities: readonly Entity[], beatId: string, frames: number): Entity[] {
  const advance = { type: "frames" as const, frames: Math.max(1, Math.round(frames)) };
  return entities.map((entity) =>
    entity.kind === "beat" && entity.id === beatId
      ? { ...entity, data: { ...entity.data, advance } }
      : entity,
  );
}

/**
 * One take as a film of its own, so takes can be watched side by side. A picked
 * take is not needed. Returns undefined when the take has no video yet.
 */
export function filmFromTake(takeId: string, entities: Iterable<Entity>): Film | undefined {
  const index = new EntityIndex(entities);
  const table = new MediaTable(index);
  const take = index.get("take", takeId);
  const assetId = table.use(take?.data.assetId, "video");
  if (!take || !assetId) return undefined;
  const empty = buildFilm(entities, { sceneIds: [] });
  const asset = index.asset(assetId);
  const shot = index.get("shot", take.data.shotId);
  const frames = (asset && clipFrames(asset, empty.fps)) ?? shot?.data.frames ?? empty.fps;
  const { shotId } = take.data;
  const span = { at: 0, frames };
  return {
    ...empty,
    id: takeId,
    frames,
    segments: [
      { id: takeId, ...span, shotId, takeId, picture: { type: "video", assetId, in: 0, fit: "cover" } },
    ],
    sounds: asset?.silentOnly || !asset?.derived.peaks
      ? []
      : [
          {
            id: takeId,
            trackId: PICTURE_TRACK,
            assetId,
            ...span,
            in: 0,
            gainDb: 0,
            fadeIn: 0,
            fadeOut: 0,
            speech: true,
          },
        ],
    tracks: [
      { id: PICTURE_TRACK, role: "dialogue", name: "Take", gainDb: 0, muted: false, solo: false },
    ],
    media: table.media,
  };
}
