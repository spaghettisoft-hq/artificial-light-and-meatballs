import type { Film, Picture, SceneSpan, Segment, SoundClip } from "./film";
import { OUTRO, PICTURE_TRACK } from "./film";
import { ducksFor } from "./duck";
import { EntityIndex, MediaTable } from "./index-entities";
import { FACES } from "./look";
import { mixParts } from "./mix";
import { holdPastEnd } from "./pictures";
import type { Entity, AssetData, EntityOf, Section } from "./types";

/** Plays a saved cut, imported or assembled, as the same kind of film. */
export function filmFromCut(cut: EntityOf<"cut">, entities: Iterable<Entity>): Film {
  return cutFilm(cut, new EntityIndex(entities));
}

export function cutFilm(cut: EntityOf<"cut">, index: EntityIndex): Film {
  const { format, mix } = cut.data;
  const table = new MediaTable(index);
  const sections = cut.data.sections.length ? cut.data.sections : renderSection(cut, index);
  const segments: Segment[] = [];
  const own: SoundClip[] = [];
  let at = 0;
  for (const section of sections) {
    const frames = Math.max(1, Math.round(section.frames));
    segments.push(...sectionSegments(section, at, frames, format.fps, index, table));
    if (section.type === "clip" && !section.muted) {
      own.push(...ownSound(section, at, frames, segments, index));
    }
    at += frames;
  }
  for (const face of FACES) table.use(cut.data.look?.[face]?.assetId, "document");
  const parts = mixParts(mix, table, at);
  const sounds = [...own, ...parts.sounds];
  const { signs = [], captions = [] } = cut.data;
  const flat = { gainDb: 0, muted: false, solo: false };
  return {
    id: cut.id,
    fps: format.fps,
    width: format.width,
    height: format.height,
    frames: at,
    segments,
    overlays: signs.filter((sign) => sign.at < at),
    sounds,
    tracks: [
      ...(own.length
        ? [{ id: PICTURE_TRACK, role: "dialogue" as const, name: "Picture", ...flat }]
        : []),
      ...parts.tracks,
    ],
    scores: parts.scores,
    activeScoreId: parts.activeScoreId,
    duckDb: parts.duckDb,
    ...(parts.stops && { stops: parts.stops }),
    ducks: ducksFor(sounds),
    captions: captions.map(({ at: from, frames, text }) => ({ at: from, frames, text })),
    cues: [],
    scenes: sceneSpans(sections, index),
    beats: [],
    shots: [],
    media: table.media,
    ...(cut.data.look && { look: cut.data.look }),
  };
}

/** A cut with no sections but a finished render plays the render. */
function renderSection(cut: EntityOf<"cut">, index: EntityIndex): Section[] {
  const assetId = cut.data.renderAssetId;
  const asset = index.asset(assetId);
  if (!assetId || asset?.media !== "video" || !asset.frames) return [];
  return [
    { id: "render", type: "clip", assetId, in: 0, frames: asset.frames, fit: "contain", muted: false },
  ];
}

function sectionSegments(
  section: Section,
  at: number,
  frames: number,
  fps: number,
  index: EntityIndex,
  table: MediaTable,
): Segment[] {
  const base: Omit<Segment, "picture"> = {
    id: section.id,
    at,
    frames,
    ...(section.sceneId !== undefined && { sceneId: section.sceneId }),
  };
  if (section.type === "clip" && table.use(section.assetId, "video")) {
    const picture: Picture = {
      type: "video",
      assetId: section.assetId,
      in: section.in,
      fit: section.fit,
      ...(section.focus && { focus: section.focus }),
      ...(section.hold && { hold: true as const }),
    };
    return holdPastEnd({ ...base, picture }, index.asset(section.assetId), fps);
  }
  if (section.type === "still" && table.use(section.assetId, "image")) {
    const { from, to, offset = 0, frames: length = frames } = section.move ?? {};
    const move = from && to && { from, to, ease: "smooth" as const, offset, frames: length };
    return [{ ...base, picture: { type: "still", assetId: section.assetId, ...(move && { move }), ...(section.focus && { focus: section.focus }) } }];
  }
  if (section.type === "card") {
    const { template, text, background } = section;
    const logo = table.use(section.logoAssetId, "image");
    table.use(background, "image");
    const font = table.use(section.fontAssetId, "document");
    return [
      { ...base, picture: { type: "card", template, text, ...(background && { background }), ...(logo && { logo }), ...(font && { font }) } },
    ];
  }
  // The file is gone. Say so on screen and keep every later frame where it was.
  return [{ ...base, picture: { type: "card", template: "missing", text: {} } }];
}

function ownSound(
  section: Section & { type: "clip" },
  at: number,
  frames: number,
  segments: readonly Segment[],
  index: EntityIndex,
): SoundClip[] {
  const asset: AssetData | undefined = index.asset(section.assetId);
  const playing = segments.find((segment) => segment.at === at);
  if (!asset || asset.silentOnly || !playing || playing.picture.type !== "video") return [];
  if (playing.picture.hold) return [];
  return [
    {
      id: `${PICTURE_TRACK}/${section.id}`,
      trackId: PICTURE_TRACK,
      assetId: section.assetId,
      at,
      frames: Math.min(frames, playing.frames),
      in: section.in,
      gainDb: 0,
      fadeIn: 0,
      fadeOut: 0,
      speech: true,
    },
  ];
}

/** Neighbouring sections of one scene are one span. */
function sceneSpans(sections: readonly Section[], index: EntityIndex): SceneSpan[] {
  const order = index.ordered("scene").map((scene) => scene.id);
  const spans: SceneSpan[] = [];
  let at = 0;
  for (const section of sections) {
    const frames = Math.max(1, Math.round(section.frames));
    const id = section.sceneId ?? section.id;
    const last = spans.at(-1);
    if (last && last.id === id) {
      last.frames += frames;
    } else {
      const scene = index.get("scene", section.sceneId)?.data;
      const known = order.indexOf(id);
      spans.push({
        id,
        number: known >= 0 ? known + 1 : spans.length + 1,
        title: scene?.title ?? (id === OUTRO ? "Outro" : ""),
        status: scene?.status ?? "open",
        at,
        frames,
        tail: 0,
      });
    }
    at += frames;
  }
  return spans;
}
