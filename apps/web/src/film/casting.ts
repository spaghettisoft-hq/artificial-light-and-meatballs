import { type Gender, genderOf } from "./gender";
import type { EntityIndex } from "./index-entities";
import type { EntityOf } from "./types";

export type ScratchVoice = { engine: "scratch"; voiceId: string; speed: number };

/** Says whatever nobody in particular says. No speaker is given it by chance. */
const NARRATOR = "af_heart";
const NARRATORS = new Set(["", "narrator", "announcer", "voice over", "voiceover", "vo"]);

/** Voices that are easy to tell apart. The whisper in `VOICES` has to be asked for. A test keeps the two in step. */
export const POOL: readonly string[] = [
  "am_michael", "bf_emma", "am_puck", "af_bella", "bm_george", "af_kore",
  "am_fenrir", "bf_isabella", "bm_lewis", "af_aoede", "am_onyx", "bm_fable",
];

const [SLOWEST, FASTEST] = [0.5, 2];

const plain = new Map<string, string>();

/** "GAIL (V.O.)" and "Gail" are one person. A film asks this for every line, so the answer is kept. */
export function plainName(name: string): string {
  const known = plain.get(name);
  if (known !== undefined) return known;
  if (plain.size > 500) plain.clear();
  const made = name.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  plain.set(name, made);
  return made;
}

type AFilm = { id?: string | undefined; data: Pick<EntityOf<"project">["data"], "casting"> };

/**
 * Whether this film can have this person. Whoever ALM found for a film is only in that one until the director says yes,
 * so the next film's moderator isn't this one's. A blocked person is one everywhere.
 */
export function isInFilm({ id, projectId, data }: EntityOf<"character">, film: AFilm | undefined): boolean {
  if (projectId !== null) return projectId === film?.id;
  if (data.likeness === "blocked" || !data.stage || data.stage === "approved") return true;
  return film?.data.casting?.some(({ characterId }) => characterId === id) ?? false;
}

/** What a film has so far. Its drawings say whom each name meant when they were made. */
export type SoFar = { takes: readonly EntityOf<"take">[]; beats: readonly EntityOf<"beat">[]; shots: readonly EntityOf<"shot">[] };

/** Whom the film has drawn under each name: somebody by their id, or null for one of its own whom nobody in the cast was then. The newest drawing counts. */
function drawnAs(takes: SoFar["takes"]): Map<string, string | null> {
  const names = new Map<string, string | null>();
  for (const { data } of takes.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
    const { shows } = data.recipe.params;
    if (!data.assetId || !Array.isArray(shows)) continue;
    for (const one of shows as unknown[]) {
      if (typeof one !== "object" || one === null || !("name" in one) || typeof one.name !== "string") continue;
      names.set(plainName(one.name), "id" in one && typeof one.id === "string" ? one.id : null);
    }
  }
  return names;
}

/**
 * Everybody a film can have. Of two with one name it has the one it cast, or a drawing would show them both. And
 * whomever it has drawn under a name, it keeps, when he says yes to another one of that name in the next film. Until
 * he links them here: one line or one shot with them is enough. Whoever he puts in the cast himself is for every film.
 */
export function peopleOf(all: readonly EntityOf<"character">[], film: AFilm | undefined, soFar?: SoFar): EntityOf<"character">[] {
  const here = all.filter((one) => isInFilm(one, film));
  const cast = new Set(film?.data.casting?.map(({ characterId }) => characterId));
  const linked = new Set(soFar ? [...soFar.beats.map(({ data }) => data.characterId), ...soFar.shots.flatMap(({ data }) => data.characterIds)] : []);
  // Whom he linked goes before whom the film only has by name.
  const isChosen = (id: string): boolean => cast.has(id) || linked.has(id);
  const names = new Set(here.filter(({ id }) => isChosen(id)).map(({ data }) => plainName(data.name)));
  const drawn = soFar ? drawnAs(soFar.takes) : new Map<string, string | null>();
  const isTaken = (id: string, name: string): boolean => {
    const known = drawn.get(name);
    // Somebody who is gone keeps no name.
    return known !== undefined && known !== id && (known === null || here.some((one) => one.id === known));
  };
  return here.filter(({ id, data }) => {
    const name = plainName(data.name);
    return isChosen(id) || data.likeness === "blocked" || (!names.has(name) && !(data.stage === "approved" && isTaken(id, name)));
  });
}

/** The studio's characters are in reach of every film. One made for a film is in that film only. */
const isInReach = (character: EntityOf<"character">, projectId: string | null | undefined): boolean =>
  character.projectId === null || character.projectId === projectId;

/** Someone speaks a beat when it is linked to them, or when it only has their name. */
export function speaks({ projectId, data }: EntityOf<"beat">, character: EntityOf<"character">): boolean {
  if (!isInReach(character, projectId)) return false;
  if (data.characterId) return data.characterId === character.id;
  const name = plainName(character.data.name);
  return name !== "" && plainName(data.speaker ?? "") === name;
}

/**
 * Gives each speaker in a film a voice of their own. The cast keeps the voice that was picked for
 * them, unless this film says otherwise. Everyone else gets one by name, first come first served, so a new speaker never changes how
 * the others sound.
 */
export class Casting {
  private readonly voices = new Map<string, ScratchVoice>();
  private readonly byId = new Map<string, EntityOf<"character">>();
  private readonly byName = new Map<string, EntityOf<"character">>();

  constructor(index: EntityIndex, projectId: string | undefined) {
    // Of two with one name the oldest counts, in whatever order they came.
    const cast = index.all("character").filter((character) => isInReach(character, projectId));
    for (const character of cast.sort((a, b) => (a.id < b.id ? -1 : 1))) this.byId.set(character.id, character);
    for (const character of peopleOf(cast, index.get("project", projectId) ?? { id: projectId, data: {} }, { takes: index.all("take"), beats: index.all("beat"), shots: index.all("shot") })) {
      const name = plainName(character.data.name);
      if (name && !this.byName.has(name)) this.byName.set(name, character);
    }
    /** Each speaker's oldest line. Ids sort by when they were made. */
    const first = new Map<string, { name: string; beatId: string; sheet: string; directions: string[] }>();
    const taken = new Set([NARRATOR]);
    const here = index.get("project", projectId)?.data.voices ?? {};
    for (const beat of index.all("beat")) {
      const character = this.characterOf(beat);
      const who = keyOf(beat, character);
      const own = here[this.keyFor(beat)] ?? here[plainName(beat.data.speaker ?? "")];
      const chosen = own ? { engine: "scratch" as const, ...own } : chosenFor(character);
      if (chosen) {
        taken.add(chosen.voiceId);
        this.voices.set(who, chosen);
      } else {
        const { beatId = beat.id, directions = [] } = first.get(who) ?? {};
        if (beat.data.action) directions.push(beat.data.action);
        const name = plainName(character?.data.name ?? beat.data.speaker ?? "");
        first.set(who, { name, beatId: beatId < beat.id ? beatId : beat.id, sheet: character?.data.description ?? "", directions });
      }
    }
    for (const [who, { name, ...about }] of [...first].sort(([, a], [, b]) => (a.beatId < b.beatId ? -1 : 1))) {
      const voiceId = NARRATORS.has(name) ? NARRATOR : pick(name, taken, genderOf(name, about));
      taken.add(voiceId);
      this.voices.set(who, { engine: "scratch", voiceId, speed: 1 });
    }
  }

  /** Whoever says this line, as a film's own voices know them: their id in the cast, which stays when they get another name, or else the name in the script. */
  keyFor(beat: EntityOf<"beat">): string {
    return this.characterOf(beat)?.id ?? plainName(beat.data.speaker ?? "");
  }

  /** How this line is said: in its speaker's voice, at its own pace. */
  voiceFor(beat: EntityOf<"beat">): ScratchVoice {
    const voice = this.voiceOf(beat);
    const { pace = 1 } = beat.data;
    return pace === 1 ? voice : { ...voice, speed: Math.min(FASTEST, Math.max(SLOWEST, Math.round(voice.speed * pace * 100) / 100)) };
  }

  /** How its speaker talks. */
  voiceOf(beat: EntityOf<"beat">): ScratchVoice {
    return this.voices.get(keyOf(beat, this.characterOf(beat))) ?? { engine: "scratch", voiceId: NARRATOR, speed: 1 };
  }

  private characterOf({ data }: EntityOf<"beat">): EntityOf<"character"> | undefined {
    return this.byId.get(data.characterId ?? "") ?? this.byName.get(plainName(data.speaker ?? ""));
  }
}

/** Two people in the cast may share a name, so someone in it goes by their id. */
const keyOf = (beat: EntityOf<"beat">, character: EntityOf<"character"> | undefined): string =>
  character ? `cast:${character.id}` : plainName(beat.data.speaker ?? "");

/** A paid voice cannot speak for free, so until then its character sounds like anyone else. */
function chosenFor(character: EntityOf<"character"> | undefined): ScratchVoice | undefined {
  const voice = character?.data.voice;
  return voice?.engine === "scratch" ? { engine: "scratch", voiceId: voice.voiceId, speed: voice.speed } : undefined;
}

/** The second letter of a voice says whether it is a woman's or a man's. */
const isOf = (voiceId: string, gender: Gender | undefined): boolean => gender === undefined || voiceId[1] === gender;

/** Starts at a place that depends only on the name, and takes the next voice nobody has, of those that fit who it is. */
function pick(name: string, taken: ReadonlySet<string>, gender: Gender | undefined): string {
  let hash = 0x811c9dc5;
  for (const letter of name) hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  const from = hash % POOL.length;
  const order = [...POOL.slice(from), ...POOL.slice(0, from)].filter((id) => isOf(id, gender));
  return order.find((id) => !taken.has(id)) ?? order[0] ?? NARRATOR;
}
