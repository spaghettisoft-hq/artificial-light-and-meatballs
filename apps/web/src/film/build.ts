import type { Film } from "./film";
import { PICTURE_TRACK, SOUND_TRACK, VOICE_TRACK } from "./film";
import { kitOf } from "../kit/kit-of";
import { type Bookend, FACES, type FilmLook, lookOf, outroOf } from "./look";
import { ducksFor } from "./duck";
import { EntityIndex, groupBy, MediaTable } from "./index-entities";
import { mixParts } from "./mix";
import { buildScene, endsItself, isCardScene, outroAfter, type SceneInput, type SceneParts } from "./scene";
import type { Aspect, Entity, EntityOf, Mix } from "./types";
import { type Unsaid, unsaidIn, Voices } from "./voice";

export type BuildOptions = {
  /** Which project to build when the entities hold more than one. */
  projectId?: string;
  /** Build only these scenes, for looping or auditioning one. */
  sceneIds?: readonly string[];
  /** Show another take: shot id to take id. Null shows the shot as it was before it had any. */
  takes?: Readonly<Record<string, string | null>>;
  /** Extra tracks and scores to play under the live film. */
  mix?: Mix;
};

export const SHAPES: Record<Aspect, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

/**
 * Turns a project into the best film that exists right now.
 *
 * Pure and total: a missing or deleted reference falls through to the next best
 * picture, so there is always a film to play.
 */
export function buildFilm(entities: Iterable<Entity>, options: BuildOptions = {}): Film {
  const { project, table, scenes, look, outro } = prepare(entities, options);
  const size = SHAPES[project?.data.aspect ?? "16:9"];

  const film: Film = {
    id: project?.id ?? "",
    fps: project?.data.fps ?? 24,
    ...size,
    frames: 0,
    segments: [],
    overlays: [],
    sounds: [],
    tracks: [],
    scores: [],
    activeScoreId: null,
    duckDb: 0,
    ducks: [],
    captions: [],
    cues: [],
    scenes: [],
    beats: [],
    shots: [],
    media: table.media,
    ...(look && { look }),
  };

  for (const scene of scenes) append(film, buildScene({ ...scene, at: film.frames }));
  if (outro) append(film, outroAfter({ ...outro.stage, at: film.frames }, outro.card, scenes.length + 1));

  addTracks(film);
  if (options.mix) addMix(film, options.mix, table);
  film.ducks = ducksFor(film.sounds);
  return film;
}

/** Lines that would be silent if the film played now, in order, with who should say them. */
export function unsaidLines(entities: Iterable<Entity>, options: Pick<BuildOptions, "projectId"> = {}): Unsaid[] {
  return prepare(entities, options).scenes.flatMap(unsaidIn);
}

/** Everything about each scene except where it starts. */
function prepare(entities: Iterable<Entity>, options: BuildOptions): { project: EntityOf<"project"> | undefined; table: MediaTable; scenes: SceneInput[]; look: FilmLook | undefined; outro?: { stage: Omit<SceneInput, "scene" | "number" | "beats" | "shots">; card: Bookend } } {
  const index = new EntityIndex(entities);
  const project = options.projectId ? index.get("project", options.projectId) : index.all("project")[0];
  const table = new MediaTable(index);
  const voices = new Voices(index, project?.id);
  const beatsByScene = groupBy(index.ordered("beat"), (beat) => beat.data.sceneId);
  const shotsByScene = groupBy(index.ordered("shot"), (shot) => shot.data.sceneId);
  const sources = new Map<string, Film | undefined>();
  const isTalk = project?.data.type === "presentation";
  const kit = kitOf(index, project?.data);
  const look = project && lookOf(kit, kit.brand ? index.all("asset") : [], project);
  for (const face of FACES) table.use(look?.[face]?.assetId, "document");
  const shared = { isTalk, kit, size: SHAPES[project?.data.aspect ?? "16:9"], idea: project?.data.idea ?? "", at: 0, last: false, fps: project?.data.fps ?? 24, index, table, voices, takes: options.takes ?? {}, sources };
  const own = index.ordered("scene").filter((scene) => !project || scene.projectId === null || scene.projectId === project.id);
  // The number is its place in the whole project, even when only some scenes are built.
  const scenes = own.flatMap((scene, position): SceneInput[] => {
    if (options.sceneIds && !options.sceneIds.includes(scene.id)) return [];
    const beats = beatsByScene.get(scene.id) ?? [];
    const shots = shotsByScene.get(scene.id) ?? [];
    const isCard = !isTalk && isCardScene(scene, beats, shots);
    // Only a commercial has these. A talk goes at his own pace to the end.
    const isBookend = project?.data.type === "commercial" && isCard;
    const kits = !isBookend ? undefined : position === own.length - 1 ? outroOf(kit) : position === 0 ? kit.intro : undefined;
    // An approved scene never changes, so it has what it had when he approved it.
    const bookend: Bookend | undefined = scene.data.status === "approved" ? scene.data.bookend : kits;
    return [{ ...shared, scene, number: position + 1, beats, shots, isCard, ...(bookend && { bookend }) }];
  });
  const last = scenes.at(-1);
  if (last) last.last = true;
  // A commercial always ends like its brand. A part of one doesn't end.
  const isEnding = last && !options.sceneIds && project?.data.type === "commercial" && !last.bookend && !endsItself(last.scene, last.beats, last.shots);
  return { project, table, scenes, look, ...(isEnding && kit.outro && { outro: { stage: shared, card: kit.outro } }) };
}

function append(film: Film, parts: SceneParts): void {
  film.scenes.push(parts.span);
  film.segments.push(...parts.segments);
  film.overlays.push(...parts.overlays);
  film.sounds.push(...parts.sounds);
  film.beats.push(...parts.beats);
  film.shots.push(...parts.shots);
  film.captions.push(...parts.captions);
  film.cues.push(...parts.cues);
  film.frames += parts.span.frames;
}

/** The live film only has the tracks it needs. */
function addTracks(film: Film): void {
  const used = new Set(film.sounds.map((sound) => sound.trackId));
  const flat = { gainDb: 0, muted: false, solo: false };
  if (used.has(VOICE_TRACK)) {
    film.tracks.push({ id: VOICE_TRACK, role: "voice", name: "Voices", ...flat });
  }
  if (used.has(PICTURE_TRACK)) {
    film.tracks.push({ id: PICTURE_TRACK, role: "dialogue", name: "Takes", ...flat });
  }
  if (used.has(SOUND_TRACK)) {
    film.tracks.push({ id: SOUND_TRACK, role: "effects", name: "Sounds", ...flat });
  }
}

function addMix(film: Film, mix: Mix, table: MediaTable): void {
  const parts = mixParts(mix, table, film.frames);
  film.tracks.push(...parts.tracks);
  film.sounds.push(...parts.sounds);
  film.scores = parts.scores;
  film.activeScoreId = parts.activeScoreId;
  film.duckDb = parts.duckDb;
  if (parts.stops) film.stops = parts.stops;
}
