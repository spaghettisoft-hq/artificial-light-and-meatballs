import type { DataOf } from "../protocol";
import { PAID_VOICES } from "../production/voices";

type FilmVoice = NonNullable<DataOf<"character">["productionVoice"]>;

/** The voices a film can be recorded in today: ElevenLabs' own, through Higgsfield. */
export const FILM_VOICES = PAID_VOICES.map(({ id, name }) => ({ voiceId: id, name }));

/** The voice somebody has in the film. Before there were two, a paid one took the rough one's place. */
export const filmVoiceOf = ({ voice, productionVoice }: DataOf<"character">): FilmVoice | undefined => productionVoice ?? (voice?.engine === "elevenlabs" ? filmVoice(voice.voiceId) : undefined);

export const filmVoice = (voiceId: string, direction = ""): FilmVoice => ({
  provider: "higgsfield",
  voiceId,
  model: "text2speech_v2",
  params: { variant: "elevenlabs", voice_type: "preset" },
  direction,
});
