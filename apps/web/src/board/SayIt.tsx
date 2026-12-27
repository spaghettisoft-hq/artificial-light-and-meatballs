import "../audio/audio.css";
import { useEffect, useState } from "react";
import { ModelControls } from "../audio/ModelControls";
import { forLine, keepFor, NOTHING_SET, type Setting, whatIsMissing } from "../audio/values";
import { castingOf } from "../cards/voices";
import { isGoing, startWork, useWork } from "../crew/jobs";
import { isOnScreen } from "../film";
import { modelFor } from "../protocol/tools";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";

/**
 * How a line is said, for a voice that takes direction. It is there only when the model that speaks on this computer has something to set,
 * and it draws whatever that is. The line gets the new sound by itself, and one undo gives the old one back.
 */
export function SayIt({ projectId, beatIds }: { projectId: string; beatIds: readonly string[] }) {
  const store = useStore();
  const model = useSelect((each) => (each.tools.now ? modelFor(each.tools.now, "tts") : undefined));
  const beats = useSelect((each) => beatIds.map((id) => each.get("beat", id)));
  const [isOpen, setOpen] = useState(false);
  const [beatId, setBeatId] = useState<string>();
  const [setting, setSetting] = useState<Setting>(NOTHING_SET);
  const works = useWork("voice", projectId);
  const controls = model?.controls ?? {};
  const modelId = model?.id;
  useEffect(() => {
    // Another model, chosen in Settings meanwhile, has controls of its own, and a job with one that it doesn't have is refused.
    setSetting((was) => keepFor(was, controls));
  }, [modelId]);
  const lines = beats.flatMap((beat) => (beat && beat.data.line.trim() && !isOnScreen(beat.data) ? [beat] : []));
  if (!model?.installed || model.missingPack || Object.keys(controls).length === 0 || lines.length === 0) return null;
  const beat = lines.find(({ id }) => id === beatId) ?? lines[0];
  if (!beat) return null;
  const last = works.findLast(({ input }) => input.beatId === beat.id);
  const missing = whatIsMissing(setting, controls);
  const say = () => startWork(store, "voice", projectId, { beatId: beat.id, text: beat.data.line, voice: castingOf(store, projectId).voiceFor(beat), ...forLine(setting) });
  if (!isOpen) {
    return (
      <Button look="quiet" onClick={() => setOpen(true)}>
        Direct a voice
      </Button>
    );
  }
  return (
    <section className="make-sound say-it" aria-label="Direct a voice">
      {lines.length > 1 && (
        <div className="model-choices" role="group" aria-label="Which line">
          {lines.map(({ id, data }) => (
            <BareButton key={id} type="button" aria-pressed={id === beat.id} onClick={() => setBeatId(id)}>
              {data.line.length > 32 ? `${data.line.slice(0, 32).trim()}…` : data.line}
            </BareButton>
          ))}
        </div>
      )}
      <ModelControls key={model.id} controls={controls} setting={setting} onChange={setSetting} projectId={projectId} />
      <Button disabled={missing !== undefined || isGoing(last)} onClick={say}>
        {isGoing(last) ? "Saying it" : "Say it this way ($0)"}
      </Button>
      {missing && <p>{missing}</p>}
      {last?.status === "failed" && <p role="status">{last.error}</p>}
    </section>
  );
}
