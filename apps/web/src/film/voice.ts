import { Casting, type ScratchVoice } from "./casting";
import { choosePicture } from "./choose";
import type { EntityIndex } from "./index-entities";
import type { SceneInput } from "./scene";
import { audibleSounds, hasSound } from "./slice";
import { isOnScreen } from "./timing";
import type { EntityOf } from "./types";

/** A line that nobody has said yet, and who should. */
export type Unsaid = { beatId: string; text: string; voice: ScratchVoice };

/** The part of a line that is said aloud. Directions in brackets are not. */
const aloud = (line: string): string => line.replace(/\([^)]*\)|\[[^\]]*\]/gu, " ");
const isSayable = (line: string): boolean => /[\p{L}\p{N}]/u.test(aloud(line));

/**
 * Every scratch voice the project has made, found by the words it says and the voice that says them.
 * Nothing has to be cleared when a line changes. The new words have no sound yet, and if they change
 * back, the old sound is still here.
 */
export class Voices {
  readonly casting: Casting;
  private readonly index: EntityIndex;
  private readonly sounds: Sounds;

  /** Only the project's own jobs count. A sample made elsewhere may say the same words. */
  constructor(index: EntityIndex, projectId: string | undefined) {
    this.casting = new Casting(index, projectId);
    this.index = index;
    this.sounds = soundsOf(index.all("job").filter((job) => job.projectId === projectId));
  }

  find(text: string, voice: ScratchVoice): string | undefined {
    return this.firstLive(this.sounds.made.get(keyOf(text, voice)));
  }

  /** The first sound of some words, whoever says them. */
  findAny(text: string): string | undefined {
    return this.firstLive(this.sounds.anyone.get(text));
  }

  /** A sound can be deleted while the job that made it stays, so this looks at the files each time. */
  private firstLive(assetIds: readonly string[] = []): string | undefined {
    return assetIds.find((id) => this.index.asset(id)?.media === "audio");
  }

  /** Whether somebody directed this sound, for these very words in this very voice. Then no plain one takes its place. */
  isDirected(assetId: string, text: string, voice: ScratchVoice): boolean {
    return this.sounds.directed.get(assetId) === keyOf(text, voice);
  }

  /** Whether a sound is known to say something else. A recording may have been written with other commas. */
  saysOther(assetId: string, text: string): boolean {
    const { words, recorded } = this.sounds;
    const known = words.get(assetId);
    const line = recorded.get(assetId);
    if (!known && line === undefined) return false;
    return !known?.has(text) && (line === undefined || !isSameSaid(line, text));
  }
}

type Job = EntityOf<"job">;
type Sounds = {
  jobs: readonly Job[];
  /** By words and voice, oldest first. */
  made: Map<string, string[]>;
  /** By words alone, oldest first. */
  anyone: Map<string, string[]>;
  /** What each scratch sound says. */
  words: Map<string, Set<string>>;
  /** The line each paid recording was made for. */
  recorded: Map<string, string>;
  /** The words and the voice of each scratch sound that somebody directed. It plays only where they put it. */
  directed: Map<string, string>;
};

/** A project keeps every voice it ever made, so they are gone through only when there is a new one. */
let last: Sounds = { jobs: [], made: new Map(), anyone: new Map(), words: new Map(), recorded: new Map(), directed: new Map() };

function soundsOf(jobs: readonly Job[]): Sounds {
  if (jobs.length === last.jobs.length && jobs.every((job, at) => job === last.jobs[at])) return last;
  const sounds: Sounds = { jobs, made: new Map(), anyone: new Map(), words: new Map(), recorded: new Map(), directed: new Map() };
  for (const job of jobs) {
    const recording = recordingOf(job);
    if (recording) sounds.recorded.set(recording.assetId, recording.line);
  }
  const done = jobs.filter(({ data }) => data.type === "voice" && data.status === "succeeded");
  for (const { data } of done.sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : 1))) {
    const { text, voice } = data.input;
    const assetId = data.result?.assetId;
    if (typeof assetId !== "string" || typeof text !== "string") continue;
    const said = text.trim();
    if (isDirected(data.input)) sounds.directed.set(assetId, keyOf(said, voice));
    else {
      addTo(sounds.made, keyOf(said, voice), assetId);
      addTo(sounds.anyone, said, assetId);
    }
    sounds.words.set(assetId, (sounds.words.get(assetId) ?? new Set()).add(said));
  }
  last = sounds;
  return sounds;
}

/** Whether somebody said how a line should sound, beside who says it. */
const DIRECTION = ["emotion", "stylePrompt", "referenceAudio", "seed", "durationTarget", "tags", "controls"];
export const isDirected = (input: Record<string, unknown>): boolean => DIRECTION.some((name) => input[name] !== undefined);

/** The voice a paid job made, and the line it was made for. Nothing for any other job. */
export function recordingOf({ data }: Job): { assetId: string; beatId: string; line: string } | undefined {
  const { beatId, line } = data.input;
  const assetId = data.result?.assetId;
  if (data.type !== "generate" || data.status !== "succeeded") return undefined;
  return typeof assetId === "string" && typeof beatId === "string" && typeof line === "string" ? { assetId, beatId, line } : undefined;
}

const heard = (line: string): string => aloud(line).toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whether two lines sound alike. A new comma, capital or direction is no reason to drop a recording. */
export const isSameSaid = (a: string, b: string): boolean => heard(a) === heard(b);

function addTo(map: Map<string, string[]>, key: string, assetId: string): void {
  const known = map.get(key);
  if (known) known.push(assetId);
  else map.set(key, [assetId]);
}

function keyOf(text: string, voice: unknown): string {
  const { voiceId, speed = 1 } = (voice ?? {}) as { voiceId?: unknown; speed?: unknown };
  return `${String(voiceId)}|${String(speed)}|${text}`;
}

/**
 * The voice heard for a beat, if it is a voice. First a real recording, or in an approved scene the
 * voice pinned when it was approved, because what he approved never changes. Then nothing, when the
 * picture comes with its own sound, because it is never talked over. Then a scratch voice that says
 * exactly these words.
 */
export function voiceOf(input: SceneInput, beat: EntityOf<"beat">): string | undefined {
  const { table } = input;
  if (isOnScreen(beat.data)) return undefined;
  const text = beat.data.line.trim();
  const own = ownVoice(input, beat);
  if (own && (own.isReal || own.isDirected || isLocked(input))) return table.use(own.assetId, "audio");
  if (hasOwnSound(input, beat)) return undefined;
  if (!own && !isSayable(text)) return undefined;
  return table.use(scratchFor(input, beat, text) ?? own?.assetId, "audio");
}

/**
 * The voice that sets the length of a line. In an approved scene only one that was there when it was
 * approved does. One that comes later is heard, and nothing moves for it.
 */
export function timingVoiceOf(input: SceneInput, beat: EntityOf<"beat">): string | undefined {
  return isLocked(input) ? ownVoice(input, beat)?.assetId : voiceOf(input, beat);
}

/** Lines that need a scratch voice made. An approved scene keeps any voice it has. */
export function unsaidIn(input: SceneInput): Unsaid[] {
  return input.beats.flatMap((beat) => {
    const text = beat.data.line.trim();
    const own = ownVoice(input, beat);
    if (isOnScreen(beat.data) || !isSayable(text) || own?.isReal || own?.isDirected || (own && isLocked(input))) return [];
    if (scratchFor(input, beat, text) || hasOwnSound(input, beat)) return [];
    return [{ beatId: beat.id, text, voice: input.voices.casting.voiceFor(beat) }];
  });
}

const isLocked = ({ scene }: SceneInput): boolean => scene.data.status === "approved";

function scratchFor(input: SceneInput, beat: EntityOf<"beat">, text: string): string | undefined {
  const { voices } = input;
  return voices.find(text, voices.casting.voiceFor(beat)) ?? (isLocked(input) ? voices.findAny(text) : undefined);
}

/**
 * The voice somebody put on the beat, unless its words are known and he has changed them since. It stays
 * on the beat either way, so the old words bring it back.
 */
function ownVoice({ index, voices }: SceneInput, beat: EntityOf<"beat">): { assetId: string; isReal: boolean; isDirected: boolean } | undefined {
  const assetId = beat.data.voiceAssetId;
  const asset = index.asset(assetId);
  if (!assetId || !asset) return undefined;
  const text = beat.data.line.trim();
  if (voices.saysOther(assetId, text)) return undefined;
  return { assetId, isReal: asset.origin !== "scratch", isDirected: voices.isDirected(assetId, text, voices.casting.voiceFor(beat)) };
}

/** A take, or a piece of an imported film, already has somebody speaking. */
function hasOwnSound(input: SceneInput, beat: EntityOf<"beat">): boolean {
  const choice = choosePicture(input, beat);
  const { index, table } = input;
  if (choice.type === "take") return hasSound(index.asset(choice.assetId));
  if (choice.type !== "source") return false;
  const heard = audibleSounds(choice.film, choice.start, choice.end - choice.start, table);
  return heard.some(({ assetId }) => hasSound(index.asset(assetId)));
}
