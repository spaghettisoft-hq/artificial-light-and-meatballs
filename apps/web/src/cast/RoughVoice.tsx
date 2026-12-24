import type { ScratchVoice } from "../film";
import type { EntityOf } from "../protocol";
import { useSelect, useStore } from "../store";
import { jobIdFor } from "../voices/job-id";
import { filmVoice } from "./film-voices";
import { roughSample } from "./samples";
import { SampleButton } from "./SampleButton";
import { VoicePicker } from "./VoicePicker";
import { findVoice, VOICES, type VoiceChoice } from "./voices";

/** The voice this Mac makes for free, for hearing a script before anybody records it. */
export function RoughVoice({ character, line }: { character: EntityOf<"character">; line: string }) {
  const store = useStore();
  const { id, projectId, data } = character;
  const { name, productionVoice } = data;
  // Before there were two, a paid voice took this one's place.
  const voice = isScratch(data.voice) ? data.voice : undefined;
  const sample = useSelect((each) => (voice ? roughSample(each, voice, line) : null));
  const chosen = findVoice(voice);
  const pick = ({ engine, voiceId, name: called }: VoiceChoice) =>
    store.change(`Give ${name} the voice ${called}`, (tx) =>
      tx.patch("character", id, {
        voice: { engine, voiceId, speed: data.voice?.speed ?? 1 },
        ...(data.voice?.engine === "elevenlabs" && !productionVoice && { productionVoice: filmVoice(data.voice.voiceId) }),
      }),
    );
  const make = async () => {
    if (!voice) return;
    // The same words in the same voice are the same job. One that failed is followed by the next.
    let jobId = "";
    for (let attempt = 1; !jobId || store.get("job", jobId); attempt += 1) jobId = await jobIdFor({ projectId, text: line, voice, attempt });
    try {
      await store.startJob({ id: jobId, type: "voice", projectId, input: { text: line, voice } });
    } catch {
      store.say("The studio could not be reached, so there is nothing to hear yet.");
    }
  };
  return (
    <section>
      <h3>In rough cuts</h3>
      <div>
        {voice && <SampleButton label={`Hear ${name || "them"} in rough cuts`} sample={sample?.asset} isMaking={sample?.state === "making"} onMake={make} />}
        <VoicePicker label="Pick a voice for rough cuts" asks={data.voice && !voice ? "Pick one for rough cuts too" : "Pick a voice"} voices={VOICES} chosen={chosen} onPick={pick} />
      </div>
      {sample?.state === "failed" && <p role="status">This Mac could not make it. Press play to try again.</p>}
    </section>
  );
}

const isScratch = (voice: EntityOf<"character">["data"]["voice"]): voice is ScratchVoice => voice?.engine === "scratch";
