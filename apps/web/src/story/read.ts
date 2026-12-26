import { type Bookend, buildFilm, isOnScreen, isSameSaid, isTitleCard, type Picture, recordingOf, VOICE_TRACK } from "../film";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";

export type Scene = EntityOf<"scene">;
export type Beat = EntityOf<"beat">;
export type Shot = EntityOf<"shot">;

/**
 * The store hands back the same array until something in it changes, so anything worked out from
 * one is kept beside it. A hundred cards then share one pass over the script for each keystroke.
 */
function perList<T extends object, R>(work: (list: T) => R): (list: T) => R {
  const known = new WeakMap<T, R>();
  return (list) => {
    const old = known.get(list);
    if (old !== undefined) return old;
    const made = work(list);
    known.set(list, made);
    return made;
  };
}

function groupByScene<E extends Beat | Shot>(list: readonly E[]): Map<string, E[]> {
  const groups = new Map<string, E[]>();
  for (const entity of list) {
    const group = groups.get(entity.data.sceneId);
    if (group) group.push(entity);
    else groups.set(entity.data.sceneId, [entity]);
  }
  return groups;
}

const beatGroups = perList<Beat[], Map<string, Beat[]>>(groupByScene);
const shotGroups = perList<Shot[], Map<string, Shot[]>>(groupByScene);

export const scenesOf = (store: Reader, projectId: string): Scene[] => store.list("scene", projectId);

export function beatsOf(store: Reader, scene: Scene): readonly Beat[] {
  return beatGroups(store.list("beat", scene.projectId)).get(scene.id) ?? [];
}

export function shotsOf(store: Reader, scene: Scene): readonly Shot[] {
  return shotGroups(store.list("shot", scene.projectId)).get(scene.id) ?? [];
}

export const isLocked = (scene: Scene | undefined): boolean => scene?.data.status === "approved";

export type Span = { at: number; frames: number };
export type Times = {
  total: number;
  scenes: ReadonlyMap<string, Span>;
  beats: ReadonlyMap<string, Span>;
  /** The voice heard for each line. */
  voices: ReadonlyMap<string, string>;
  /** The take on screen for each shot that has one there, clip or still. */
  takes: ReadonlyMap<string, string>;
  /** The shot on screen when each line starts, if it is one with a take. */
  shotOn: ReadonlyMap<string, string>;
  /** The first take on screen in each scene that has one. */
  opensOn: ReadonlyMap<string, string>;
  /** What is on screen first in a scene that plays the brand's own start or end. */
  bookends: ReadonlyMap<string, Picture>;
  /** That start or end itself, as the kit has it. */
  kits: ReadonlyMap<string, Bookend>;
};

const times = new WeakMap<Scene[], { inputs: readonly unknown[]; times: Times }>();
const NOTHING: Times = { total: 0, scenes: new Map(), beats: new Map(), voices: new Map(), takes: new Map(), shotOn: new Map(), opensOn: new Map(), bookends: new Map(), kits: new Map() };

/**
 * Where every scene and line starts and how long it runs, in frames. It asks the film, so a length on
 * a card is the length that plays. A hundred scenes take half a millisecond.
 */
export function timesOf(store: Reader, projectId: string): Times {
  const project = store.get("project", projectId);
  if (!project) return NOTHING;
  const scenes = scenesOf(store, projectId);
  const parts = [scenes, store.list("beat", projectId), store.list("shot", projectId), store.list("take", projectId), store.list("cut", projectId), store.list("asset"), store.list("character"), store.list("job", projectId), store.list("brand"), store.list("campaign")];
  const inputs = [project.data, ...parts];
  const known = times.get(scenes);
  if (known?.inputs.every((input, index) => input === inputs[index])) return known.times;
  const film = buildFilm([project, ...parts.flat()], { projectId });
  const byId = <S extends Span & { id: string }>(spans: readonly S[]) => new Map(spans.map(({ id, at, frames }) => [id, { at, frames }]));
  const voices = new Map(film.sounds.flatMap(({ id, trackId, assetId }) => (trackId === VOICE_TRACK ? [[id.slice(VOICE_TRACK.length + 1), assetId] as const] : [])));
  // The film names a picture after what it shows, such as "take/{shot}/{take}".
  const takes = new Map(
    film.segments.flatMap(({ id }) => {
      const [kind, shotId, takeId] = id.split("/");
      return kind === "take" && shotId && takeId ? [[shotId, takeId] as const] : [];
    }),
  );
  const opensOn = new Map<string, string>();
  for (const { id, sceneId } of film.segments) {
    const [kind, , takeId] = id.split("/");
    if (kind === "take" && takeId && sceneId && !opensOn.has(sceneId)) opensOn.set(sceneId, takeId);
  }
  const bookends = new Map(
    film.segments.flatMap(({ id, sceneId }) => {
      const first = id.startsWith("kit/") ? film.segments.find((each) => each.sceneId === sceneId) : undefined;
      return sceneId && first ? [[sceneId, first.picture] as const] : [];
    }),
  );
  const kits = new Map(film.scenes.flatMap(({ id, bookend }) => (bookend ? [[id, bookend] as const] : [])));
  const shotOn = new Map<string, string>();
  let at = 0;
  for (const beat of film.beats) {
    while ((film.segments[at + 1]?.at ?? Number.POSITIVE_INFINITY) <= beat.at) at += 1;
    const [kind, shotId] = film.segments[at]?.id.split("/") ?? [];
    if (kind === "take" && shotId) shotOn.set(beat.id, shotId);
  }
  const made: Times = { total: film.frames, scenes: byId(film.scenes), beats: byId(film.beats), voices, takes, shotOn, opensOn, bookends, kits };
  times.set(scenes, { inputs, times: made });
  return made;
}

/** The card or the picture a scene opens on when the brand's own start or end plays in it. */
export const bookendOf = (store: Reader, scene: Scene): Picture | undefined => timesOf(store, scene.projectId ?? "").bookends.get(scene.id);

/** The words of a scene that is a plain title card, or that the brand's kit fills in. */
export function cardWords(store: Reader, scene: Scene): string | undefined {
  const bookend = bookendOf(store, scene);
  if (bookend) return (bookend.type === "card" && bookend.text.title) || scene.data.title;
  const beats = beatsOf(store, scene);
  // A picture of his own makes it one, and so does footage.
  if (scene.data.source || scene.data.frameAssetId || scene.data.previs?.mode === "previs-3d" || beats.some(({ data }) => data.frameAssetId)) return undefined;
  if (!isTitleCard(beats.map(({ data }) => data), shotsOf(store, scene).map(({ data }) => data), scene.data)) return undefined;
  return beats.filter(({ data }) => isOnScreen(data)).map(({ data }) => data.line.trim()).find(Boolean);
}

export type Recording = { assetId: string; beatId: string; line: string };

/** Paid voices by the line they were made for, oldest first. */
const recordings = perList((jobs: EntityOf<"job">[]): Map<string, Recording[]> => {
  const groups = new Map<string, Recording[]>();
  for (const job of [...jobs].sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : 1))) {
    const made = recordingOf(job);
    if (made) groups.set(made.beatId, [...(groups.get(made.beatId) ?? []), made]);
  }
  return groups;
});

/** A real recording on this line, unless it is known to say something else by now. */
export function recordingOn(store: Reader, beat: Beat): EntityOf<"asset"> | undefined {
  const asset = store.get("asset", beat.data.voiceAssetId);
  if (!asset || asset.data.origin === "scratch" || !beat.projectId) return undefined;
  const made = recordings(store.list("job", beat.projectId)).get(beat.id)?.find(({ assetId }) => assetId === asset.id);
  return made && !isSameSaid(made.line, beat.data.line) ? undefined : asset;
}

/** A performance made for this line that is not heard, because its words changed or it never landed. */
export function unheardRecording(store: Reader, beat: Beat): Recording | undefined {
  if (!beat.projectId) return undefined;
  const made = recordings(store.list("job", beat.projectId)).get(beat.id)?.filter(({ assetId }) => store.get("asset", assetId));
  if (!made?.length) return undefined;
  const heard = timesOf(store, beat.projectId).voices.get(beat.id);
  if (heard && store.get("asset", heard)?.data.origin !== "scratch") return undefined;
  return made.find(({ assetId }) => assetId === beat.data.voiceAssetId) ?? made.at(-1);
}

/** The first thing said in a scene, for a card with no picture. */
export function firstLine(store: Reader, scene: Scene): string {
  return beatsOf(store, scene).find((beat) => beat.data.line)?.data.line ?? "";
}

/** 1 is A, 26 is Z, 27 is AA, as a slate has it. */
export function shotLetter(index: number): string {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : shotLetter(Math.floor(index / 26) - 1) + letter;
}
