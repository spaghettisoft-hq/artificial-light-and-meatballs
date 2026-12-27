import { useState } from "react";
import { ModelControls } from "../audio/ModelControls";
import { forLine, keepFor, NOTHING_SET, type Setting, whatIsMissing } from "../audio/values";
import { isGoing, startWork, useWork } from "../crew/jobs";
import type { ScratchVoice } from "../film";
import type { EntityOf } from "../protocol";
import { modelFor } from "../protocol/tools";
import { useSelect, useStore } from "../store";
import { jobIdFor } from "../voices/job-id";
import { filmVoice } from "./film-voices";
import { roughSample } from "./samples";
import { SampleButton } from "./SampleButton";
import { VoicePicker } from "./VoicePicker";
import { Button } from "../ui";
import { type VoiceChoice, voicesHere } from "./voices";

/** The voice this Mac makes for free, for hearing a script before anybody records it. */
export function RoughVoice({ character, line }: { character: EntityOf<"character">; line: string }) {
  const store = useStore();
  const { id, projectId, data } = character;
  const { name, productionVoice } = data;
  // Before there were two, a paid voice took this one's place.
  const voice = isScratch(data.voice) ? data.voice : undefined;
  const sample = useSelect((each) => (voice ? roughSample(each, voice, line) : null));
  const model = useSelect((each) => (each.tools.now ? modelFor(each.tools.now, "tts") : undefined));
  const voices = voicesHere(model?.voices);
  const chosen = voices.find(({ voiceId }) => voiceId === voice?.voiceId);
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
        <VoicePicker label="Pick a voice for rough cuts" asks={data.voice && !voice ? "Pick one for rough cuts too" : "Pick a voice"} voices={voices} chosen={chosen} onPick={pick} />
      </div>
      {sample?.state === "failed" && <p role="status">This Mac could not make it. Press play to try again.</p>}
      {voice && model?.installed && Object.keys(model.controls ?? {}).length > 0 && <Directed key={model.id} character={character} line={line} voice={voice} controls={model.controls ?? {}} />}
    </section>
  );
}

type DirectedProps = { character: EntityOf<"character">; line: string; voice: ScratchVoice; controls: NonNullable<Parameters<typeof keepFor>[1]> };

/** The same line with some direction, for whoever takes it. It is only to hear. A line in a film gets its own in Rough Cut. */
function Directed({ character: { projectId, data }, line, voice, controls }: DirectedProps) {
  const store = useStore();
  const [setting, setSetting] = useState<Setting>(NOTHING_SET);
  const [jobId, setJobId] = useState<string>();
  // From the moment he asks, also while it is still on this device. One that the studio refused is on neither list, so he can ask again.
  const work = useWork("voice", projectId).find(({ id }) => id === jobId);
  const asset = useSelect((each) => each.get("asset", String(work?.result?.assetId)));
  const missing = whatIsMissing(setting, controls);
  // The answer can be here a moment before its file.
  const isMaking = isGoing(work) || (work?.status === "succeeded" && !asset);
  const make = () => setJobId(startWork(store, "voice", projectId, { text: line, voice, ...forLine(setting) }));
  return (
    <details>
      <summary>Try some direction</summary>
      <ModelControls controls={controls} setting={setting} onChange={(next) => { setSetting(next); setJobId(undefined); }} projectId={projectId} />
      <div>
        {asset ? <SampleButton label={`Hear ${data.name || "them"} with direction`} sample={asset} /> : <Button disabled={missing !== undefined || isMaking} onClick={make}>{isMaking ? "Making it now" : "Say it this way"}</Button>}
      </div>
      {missing && <p>{missing}</p>}
      {work?.status === "failed" && <p role="status">{work.error}</p>}
    </details>
  );
}

const isScratch = (voice: EntityOf<"character">["data"]["voice"]): voice is ScratchVoice => voice?.engine === "scratch";
