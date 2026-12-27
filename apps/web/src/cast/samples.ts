import { isDirected, recordingOf, speaks } from "../film";
import type { DataOf, EntityOf } from "../protocol";
import type { Store } from "../store";
import { filmVoiceOf } from "./film-voices";

type Character = EntityOf<"character">;
type Asset = EntityOf<"asset">;
type Voice = NonNullable<DataOf<"character">["voice"]>;

/** The studio takes 300 characters for a sample that belongs to no film. */
const MOST = 300;

/** What the film's voice has said, oldest first, in every film. */
function recordings(store: Store, character: Character): { line: string; beatId: string; asset: Asset }[] {
  const voiceId = filmVoiceOf(character.data)?.voiceId;
  if (!voiceId) return [];
  return store.list("job").flatMap((job) => {
    const recording = recordingOf(job);
    if (!recording || voiceIn(job.data.input) !== voiceId) return [];
    const asset = store.get("asset", recording.assetId);
    return asset ? [{ line: recording.line.trim(), beatId: recording.beatId, asset }] : [];
  });
}

const voiceIn = ({ recipe }: Record<string, unknown>): unknown => (recipe as { params?: Record<string, unknown> } | undefined)?.params?.voice_id;

/**
 * The line both voices say, so they can be told apart by their sound alone. One of theirs that the film's
 * voice has recorded comes first, because the other voice can say anything for free.
 */
export function sampleLine(store: Store, character: Character): string {
  const { catchphrases = [], name } = character.data;
  const catchphrase = catchphrases[0]?.trim();
  const beats = new Map(store.list("beat").filter((beat) => speaks(beat, character) && /\p{L}/u.test(beat.data.line)).map((beat) => [beat.id, beat]));
  const recorded = recordings(store, character).filter(({ line, beatId }) => line.length <= MOST && (line === catchphrase || beats.has(beatId)));
  const said = recorded.find(({ line }) => line === catchphrase) ?? recorded.at(-1);
  return (said?.line || catchphrase || [...beats.values()].at(-1)?.data.line.trim() || `Hello. I’m ${name || "new here"}.`).slice(0, MOST);
}

/** The film's voice saying exactly this line. */
export const filmSample = (store: Store, character: Character, line: string): Asset | undefined => recordings(store, character).findLast((each) => each.line === line)?.asset;

export type Sample = { asset?: Asset; state: "ready" | "making" | "none" | "failed" };

/** The rough-cut voice saying this line, as this Mac made it. One that somebody directed or that copies another voice isn't how it sounds in the film. */
export function roughSample(store: Store, voice: Voice, line: string): Sample {
  const job = store.list("job").findLast(({ data: { type, input } }) => type === "voice" && !isDirected(input) && input.text === line && isVoice(input.voice, voice));
  if (!job) return { state: "none" };
  const asset = store.get("asset", String(job.data.result?.assetId));
  if (asset) return { asset, state: "ready" };
  if (job.data.status === "failed") return { state: "failed" };
  return { state: job.data.status === "queued" || job.data.status === "running" ? "making" : "none" };
}

const isVoice = (asked: unknown, { voiceId, speed }: Voice) =>
  typeof asked === "object" && asked !== null && "voiceId" in asked && asked.voiceId === voiceId && (!("speed" in asked) || asked.speed === speed);
