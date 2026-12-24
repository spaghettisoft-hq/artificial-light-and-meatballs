import type { Entity, Media, Mix, Section } from "../../film";
import type { DataOf, Kind } from "../../protocol";

/** What `scripts/make-test-media.mjs` wrote. */
export type Manifest = {
  fps: number;
  assets: Record<string, LabAsset>;
};
type LabAsset = {
  file: string;
  posterFile?: string;
  soundFile?: string;
  media: Media["media"];
  mime: string;
  sha256: string;
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
  durationMs?: number;
  speaker?: string;
  line?: string;
};

export const LAB_MEDIA = "/.run/player-lab/";

function entity<K extends Kind>(kind: K, id: string, data: DataOf<K>): Entity {
  const envelope = { rev: 1, deleted: false, updatedAt: "2026-12-22T00:00:00Z" };
  const updatedBy = { type: "system" as const, name: "lab" };
  // The kind was chosen by the caller, which is the pairing the union describes.
  return { ...envelope, id, kind, projectId: null, updatedBy, data } as Entity;
}

/** The sha256 slots carry file names here, so the player's `resolve` can be one line. */
export function assetEntities({ assets }: Manifest): Entity[] {
  return Object.entries(assets).map(([id, asset]) => {
    const { media, mime, width, height, frames, fps, durationMs, posterFile, soundFile } = asset;
    return entity("asset", id, {
      sha256: asset.file,
      name: id,
      mime,
      bytes: 0,
      media,
      width,
      height,
      frames,
      fps,
      durationMs,
      rights: "cleared",
      origin: "scratch",
      silentOnly: false,
      workspace: "studio",
      tags: [],
      derived: {
        ...(posterFile && { poster: posterFile }),
        ...(soundFile && { sound: soundFile }),
        ...(media === "video" && { peaks: `${id}.peaks.json` }),
      },
    });
  });
}

export function scores(active = "score-low"): Mix {
  return {
    tracks: [],
    scores: ["score-low", "score-mid", "score-high"].map((id) => ({
      id,
      name: id === "score-low" ? "Brass" : id === "score-mid" ? "Strings" : "Noodles",
      assetId: id,
      rights: "temp",
    })),
    activeScoreId: active,
    duckDb: -10,
    targetLufs: -16,
  };
}

type LabBeat = {
  voice?: number;
  line?: string;
  speaker?: string;
  action?: string;
  gap?: number;
  frames?: number;
  still?: number;
  take?: string;
  cue?: boolean;
};
type LabScene = { title: string; still?: number; action?: string; beats: LabBeat[] };

const rank = (index: number): string => `a${String(index).padStart(4, "0")}`;

export function buildProject(
  manifest: Manifest,
  scenes: LabScene[],
  aspect: "16:9" | "9:16" = "16:9",
): Entity[] {
  const project = entity("project", "project", {
    type: "commercial",
    title: "The Long Boil",
    stage: "board",
    workspace: "studio",
    fps: 24,
    aspect,
    archived: false,
  });
  return [...assetEntities(manifest), project, ...scenes.flatMap((scene, s) => sceneOf(manifest, scene, s))];
}

function sceneOf(manifest: Manifest, scene: LabScene, s: number): Entity[] {
  const sceneId = `scene-${s}`;
  return [
    entity("scene", sceneId, {
      order: rank(s),
      title: scene.title,
      status: s % 4 === 0 ? "approved" : "open",
      action: scene.action ?? "",
      sound: "",
      frameAssetId: scene.still === undefined ? undefined : `still-${scene.still}`,
    }),
    ...scene.beats.flatMap((beat, b) => beatOf(manifest, sceneId, beat, `${s}-${b}`, rank(b))),
  ];
}

function beatOf(manifest: Manifest, sceneId: string, beat: LabBeat, key: string, order: string): Entity[] {
  const voice = beat.voice === undefined ? undefined : manifest.assets[`voice-${beat.voice}`];
  const spoken = entity("beat", `beat-${key}`, {
    sceneId,
    order,
    line: beat.line ?? voice?.line ?? "",
    speaker: beat.speaker ?? voice?.speaker,
    action: beat.action ?? "",
    gapFrames: beat.gap ?? 0,
    advance: beat.cue
      ? { type: "cue", label: "Next" }
      : beat.frames
        ? { type: "frames", frames: beat.frames }
        : { type: "auto" },
    alternates: [],
    voiceAssetId: voice && `voice-${beat.voice}`,
    frameAssetId: beat.still === undefined ? undefined : `still-${beat.still}`,
  });
  if (!beat.take) return [spoken];
  const shot = entity("shot", `shot-${key}`, {
    sceneId,
    order,
    beatIds: [spoken.id],
    title: "",
    camera: "",
    prompt: "",
    characterIds: [],
    params: {},
    frames: beat.frames ?? 48,
    pickedTakeId: `take-${key}`,
  });
  return [spoken, shot, takeOf(`take-${key}`, shot.id, 1, beat.take)];
}

export function takeOf(id: string, shotId: string, number: number, assetId: string): Entity {
  const recipe = { provider: "lab", model: "none", prompt: "", params: {}, referenceAssetIds: [] };
  return entity("take", id, { shotId, number, assetId, recipe, status: "ready" });
}

/** A film at every stage at once: some takes, some stills, some lines still only words. */
export function demoProject(manifest: Manifest): Entity[] {
  return buildProject(manifest, [
    { title: "The idea", still: 0, beats: [{ voice: 0, gap: 12 }, { voice: 4, gap: 10 }] },
    { title: "The meatball", beats: [{ voice: 1, take: "clip-0", frames: 84 }] },
    { title: "The light", beats: [{ voice: 2, take: "clip-1", frames: 40, gap: 6 }, { voice: 3, take: "clip-2", frames: 48, gap: 14 }] },
    { title: "The budget", beats: [{ voice: 5, frames: 20 }, { voice: 6, gap: 26 }, { voice: 7, gap: 8 }] },
    { title: "The noodles", still: 2, beats: [{ voice: 8, gap: 8 }, { take: "clip-3", frames: 60, line: "The pot begins to hum." }] },
    { title: "Rolling", beats: [{ voice: 9, take: "clip-4", frames: 40, gap: 12 }, { frames: 60, still: 4, action: "The ladle turns to face the camera." }] },
  ]);
}

/** A hundred scenes of every kind, for scrolling and scrubbing under load. */
export function hundredScenes(manifest: Manifest): Entity[] {
  const scenes = Array.from({ length: 100 }, (_, s): LabScene => {
    const kind = s % 5;
    return {
      title: `Scene ${s + 1}`,
      ...(kind === 1 && { still: s % 6 }),
      beats: Array.from({ length: 1 + (s % 3) }, (_, b): LabBeat => ({
        voice: (s * 3 + b) % 10,
        gap: (s * 7 + b * 5) % 24,
        ...(kind === 2 && { take: `clip-${(s + b) % 6}`, frames: 48 + ((s * 11) % 40) }),
        ...(kind === 3 && { still: (s + b) % 6 }),
      })),
    };
  });
  return buildProject(manifest, scenes);
}

export function slidesProject(manifest: Manifest): Entity[] {
  return buildProject(manifest, [
    { title: "Opening", beats: [{ still: 0, line: "Good evening.", cue: true }] },
    { title: "The plan", beats: [{ still: 1, line: "One pot.", cue: true }, { still: 3, line: "Many meatballs.", cue: true }] },
    { title: "Close", beats: [{ line: "Thank you.", frames: 48 }] },
  ]);
}

export function tallProject(manifest: Manifest): Entity[] {
  return buildProject(
    manifest,
    [
      { title: "Hook", beats: [{ line: "Wait for it.", speaker: "Narrator", frames: 36 }] },
      { title: "Take", beats: [{ take: "tall-0", frames: 96, line: "There it is." }] },
    ],
    "9:16",
  );
}

function cutOf(id: string, sections: Section[], mix: Mix): Entity {
  const format = { width: 1920, height: 1080, fps: 24 };
  return entity("cut", id, { name: id, number: 1, status: "draft", sections, mix, format, basis: {} });
}

/** Hard cuts between files, close together. `lengths` in frames. */
export function cutsProject(
  manifest: Manifest,
  lengths = [36, 30, 42, 24, 36, 30, 48, 36],
): Entity[] {
  const sections = lengths.map(
    (frames, index): Section => ({
      id: `section-${index}`,
      type: "clip",
      assetId: `clip-${index % 6}`,
      in: 20 + index * 13,
      frames,
      fit: "cover",
      muted: index % 2 === 1,
    }),
  );
  return [...assetEntities(manifest), cutOf("cuts", sections, { ...scores(), duckDb: 0 })];
}

const TITLES = ["Cold open", "The call", "The kitchen", "The boil", "The tasting", "The end"];

const longSection = (index: number, frames = 240): Section => ({
  id: `section-${index}`,
  sceneId: `scene-${index}`,
  type: "clip",
  assetId: "long",
  in: index * 240,
  frames,
  fit: "contain",
  muted: false,
});

function imported(manifest: Manifest, id: string, sections: Section[]): Entity[] {
  const scenes = TITLES.map((title, index) =>
    entity("scene", `scene-${index}`, {
      order: rank(index),
      title,
      status: "open",
      action: "",
      sound: "",
    }),
  );
  return [...assetEntities(manifest), ...scenes, cutOf(id, sections, { ...scores(), scores: [], duckDb: 0 })];
}

/** One long file cut into scenes with nothing removed, like an imported commercial. */
export function importedProject(manifest: Manifest): Entity[] {
  return imported(manifest, "imported", TITLES.map((_, index) => longSection(index)));
}

/** A cut that plays one video from start to end. */
export function oneClip(manifest: Manifest, assetId: string): Entity[] {
  const frames = manifest.assets[assetId]?.frames ?? 0;
  return imported(manifest, "one-clip", [{ id: "section-0", type: "clip", assetId, in: 0, frames, fit: "contain", muted: false }]);
}

/** The same cut with one scene swapped, one trimmed and a new ending. */
export function importedRevision(manifest: Manifest): Entity[] {
  const text = {
    title: "The Long Boil",
    tagline: "Lights. Camera. Al dente.",
    link: "example.com/boil",
    qr: "https://example.com/boil",
  };
  const base = { id: "section-1", sceneId: "scene-1", frames: 240 };
  return imported(manifest, "imported-2", [
    longSection(0),
    { ...base, type: "clip", assetId: "clip-2", in: 0, fit: "cover", muted: false },
    longSection(2),
    longSection(3, 180),
    longSection(4),
    { id: "section-5", sceneId: "scene-5", frames: 120, type: "card", template: "end", text },
  ]);
}

/** A project whose scenes play neighbouring parts of one imported film, with an effect and music under it. */
export function importedScenes(manifest: Manifest): Entity[] {
  const clip = (assetId: string, gainDb: number) => ({ assetId, at: 0, in: 0, frames: 480, gainDb, fadeIn: 0, fadeOut: 0 });
  const track = (id: string, role: "effects" | "music", assetId: string, gainDb: number) =>
    ({ id, role, name: id, clips: [clip(assetId, gainDb)], gainDb: 0, muted: false, solo: false });
  const mix: Mix = {
    tracks: [track("fx", "effects", "tone-330", -6), track("music", "music", "tone-550", -9)],
    scores: [],
    duckDb: 0,
    targetLufs: -16,
  };
  const project = buildProject(manifest, []).filter(({ kind }) => kind === "project");
  const scene = (index: number, start: number, end: number): Entity =>
    entity("scene", `imported-${index}`, {
      order: rank(index),
      title: "",
      status: "open",
      action: "",
      sound: "",
      source: { cutId: "whole", start, end },
    });
  return [
    ...assetEntities(manifest),
    ...project,
    cutOf("whole", [longSection(0, 480)], mix),
    scene(0, 10, 79),
    scene(1, 79, 200),
  ];
}
