import type { EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { useSelect, useStore } from "../store";
import { FILM_VOICES, filmVoice, filmVoiceOf } from "./film-voices";
import { SampleButton } from "./SampleButton";
import { filmSample } from "./samples";
import { VoicePicker } from "./VoicePicker";

/** The voice for the finished film. Choosing it is free. Recording a line is what costs, and that asks first. */
export function FilmVoice({ character, line }: { character: EntityOf<"character">; line: string }) {
  const store = useStore();
  const { id, data } = character;
  const { name } = data;
  const known = filmVoiceOf(data);
  const sample = useSelect((each) => filmSample(each, character, line));
  const chosen = known && (FILM_VOICES.find(({ voiceId }) => voiceId === known.voiceId) ?? { voiceId: known.voiceId, name: known.voiceId });
  return (
    <section>
      <h3>In the film</h3>
      <div>
        {sample && <SampleButton label={`Hear ${name || "them"} in the film`} sample={sample} />}
        <VoicePicker
          label="Pick a voice for the film"
          asks="Pick a voice when it is time for the real thing"
          voices={FILM_VOICES}
          chosen={chosen && { ...chosen, sounds: "ElevenLabs" }}
          onPick={(picked) => store.change(`Give ${name} the voice ${picked.name} in the film`, (tx) => tx.patch("character", id, { productionVoice: filmVoice(picked.voiceId, known?.direction) }))}
        />
      </div>
      {known && (
        <DraftText
          name={`direction.${id}`}
          label="Direction for the voice"
          placeholder="How to say it, such as “tired, amused, close to the microphone”"
          value={known.direction}
          onFinish={(direction) => store.change("Direct the voice", (tx) => tx.patch("character", id, { productionVoice: { ...known, direction } }))}
        />
      )}
      {known && !sample && <p className="sheet-line">Heard here once a line of theirs is recorded in Production.</p>}
    </section>
  );
}
