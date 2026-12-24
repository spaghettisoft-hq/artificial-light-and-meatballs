import { isOnScreen, isSameSaid, recordingOf } from "../../film";
import { EntityIndex, groupBy } from "../../film/index-entities";
import type { EntityOf } from "../../protocol";
import { linesOf } from "../edit/lines";
import { type Edit, lengthOf, shotAt, shotsOf } from "../edit/shots";

/** A sound in a cut that somebody may speak in. */
export type Heard = { at: number; in: number; frames: number; assetId: string };

/** What a sound says, and which lines of the script that was. `isGuess` when only today's script says so. */
type Said = { text: string; beatIds: readonly string[]; isGuess: boolean };

type Script = {
  /** Each sound of which it is known what it says. */
  recorded: { heard: Heard; text: string }[];
  /** The sound of a film that came in. All that is known of it is what each scene says. */
  film: Heard[];
  scenes: { sceneId: string; lines: string[] }[];
  /** For some of this, today's script is all there is to go by. */
  isGuess: boolean;
};

/** Who says what in a cut. */
export function scriptOf(edit: Edit, index: EntityIndex): Script {
  const bySound = wordsBySound(index);
  const speech = speechOf(edit);
  const known = speech.flatMap((heard) => {
    const said = bySound.get(heard.assetId);
    return said ? [{ heard, said }] : [];
  });
  // A scratch voice of ALM's own is known by the job that made it. Any other came in with a film.
  const isImported = ({ assetId }: Heard) => ["import", "scratch"].includes(index.asset(assetId)?.origin ?? "") && !bySound.has(assetId);
  const dialogue = speech.filter(isImported);
  // A film's whole mix may be one file, with the dialogue in it.
  const mixes = played(edit, edit.mix.tracks.filter(({ role, muted }) => role === "effects" && !muted).flatMap(({ clips }) => clips));
  const film = dialogue.length > 0 ? dialogue : mixes.filter(isImported);
  const isIn = (sceneId: string, { at }: Heard) => shotAt(edit, at)?.section.sceneId === sceneId;
  // A voice that was made for its words only doesn't name its line. The same words may be said in another scene too.
  const isSaid = ({ id, data }: EntityOf<"beat">) =>
    known.some(({ heard, said }) => (said.beatIds.length > 0 ? said.beatIds.includes(id) : isIn(data.sceneId, heard) && isSameSaid(said.text, data.line)));
  const shown = new Set(edit.sections.map(({ sceneId }) => sceneId));
  const left = film.length > 0 ? index.ordered("beat").filter((beat) => shown.has(beat.data.sceneId) && isSpoken(beat) && !isSaid(beat)) : [];
  return {
    recorded: known.map(({ heard, said }) => ({ heard, text: said.text })),
    film,
    scenes: [...groupBy(left, ({ data }) => data.sceneId)].map(([sceneId, beats]) => ({ sceneId, lines: beats.map(({ data }) => data.line.trim()) })),
    isGuess: left.length > 0 || known.some(({ said }) => said.isGuess),
  };
}

/** The voices, the takes, and what clips say themselves. */
function speechOf(edit: Edit): Heard[] {
  const own = shotsOf(edit).flatMap(({ section, was: { at, frames } }) => (section.type === "clip" && !section.muted && !section.hold ? [{ at, in: section.in, frames, assetId: section.assetId }] : []));
  return played(edit, [...linesOf(edit), ...own]);
}

/** Nothing is heard after the end of the film. */
function played(edit: Edit, sounds: readonly Heard[]): Heard[] {
  const end = lengthOf(edit);
  return sounds.filter(({ at }) => at < end).map((heard) => ({ ...heard, frames: Math.min(heard.frames, end - heard.at) }));
}

/** A sound was recorded once, and the script may say something else by now. It is right only where nobody wrote down what was said. */
function wordsBySound(index: EntityIndex): Map<string, Said> {
  const words = new Map<string, Said>();
  for (const { id, data } of index.all("beat")) if (data.voiceAssetId) words.set(data.voiceAssetId, { text: data.line, beatIds: [id], isGuess: true });
  for (const job of index.all("job")) {
    const { type, result, input } = job.data;
    const recording = recordingOf(job);
    if (recording) words.set(recording.assetId, { text: recording.line, beatIds: [recording.beatId], isGuess: false });
    else if (type === "voice" && typeof result?.assetId === "string" && typeof input.text === "string") {
      words.set(result.assetId, { text: input.text, beatIds: typeof input.beatId === "string" ? [input.beatId] : [], isGuess: false });
    }
  }
  for (const { data } of index.all("take")) {
    if (!data.assetId) continue;
    const today = (index.get("shot", data.shotId)?.data.beatIds ?? []).flatMap((id) => index.get("beat", id) ?? []).filter(isSpoken);
    const lines = data.recipe.lines ?? today.map((beat) => ({ beatId: beat.id, text: beat.data.line.trim() }));
    words.set(data.assetId, { text: lines.map(({ text }) => text).join(" "), beatIds: lines.map(({ beatId }) => beatId), isGuess: !data.recipe.lines && lines.length > 0 });
  }
  return words;
}

const isSpoken = ({ data }: EntityOf<"beat">): boolean => data.line.trim() !== "" && !isOnScreen(data);
