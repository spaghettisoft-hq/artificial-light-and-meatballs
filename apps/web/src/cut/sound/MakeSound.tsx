import { useEffect, useState } from "react";
import type { AudioTask } from "../../../../../engines/audio/manifest.ts";
import { ModelControls } from "../../audio/ModelControls";
import { forModel, keepFor, NOTHING_SET, type Setting, whatIsMissing } from "../../audio/values";
import { isGoing, startWork, useWork, type Work } from "../../crew/jobs";
import { SampleButton } from "../../cast/SampleButton";
import { bareName } from "../../media";
import { type AudioInput, audioResult } from "../../protocol";
import { modelFor, type ToolEntry } from "../../protocol/tools";
import { useSelect, useStore } from "../../store";
import { Button, SegmentedControl } from "../../ui";
import { Music } from "../../ui/icons";
import type { Desk } from "../desk";
import { addEffect, addScore } from "../edit/mix";

type Task = Extract<AudioTask, "music" | "sfx_text">;
const TASKS: readonly { task: Task; label: string; hint: string }[] = [
  { task: "music", label: "Music", hint: "A slow waltz on a broken piano" },
  { task: "sfx_text", label: "Sound effect", hint: "A heavy door slams far away" },
];
/** So many of the last ones are there to use. All of them are in the library. */
const SHOWN = 4;

const isReady = (entry: ToolEntry | undefined): entry is ToolEntry => entry !== undefined && entry.installed && entry.missingPack === undefined;

/** Music and sounds from a few words, by the models on this computer and for nothing. Without a model there is nothing to see here. */
export function MakeSound({ desk, projectId }: { desk: Desk; projectId: string }) {
  const store = useStore();
  const tools = useSelect((each) => each.tools.now);
  const ways = TASKS.flatMap((way) => {
    const model = tools ? modelFor(tools, way.task) : undefined;
    return isReady(model) ? [{ ...way, model }] : [];
  });
  const [isOpen, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Task>("music");
  const [prompt, setPrompt] = useState("");
  const [setting, setSetting] = useState<Setting>(NOTHING_SET);
  const works = useWork("audio", projectId).filter(({ input }) => TASKS.some(({ task }) => task === input.does));
  const way = ways.find(({ task }) => task === chosen) ?? ways[0];
  const controls = way?.model.controls ?? {};
  const modelId = way?.model.id;
  useEffect(() => {
    // Another model, chosen here or in Settings, has controls of its own.
    setSetting((was) => keepFor(was, controls));
  }, [modelId]);
  if (!way && works.length === 0) return null;
  const missing = prompt.trim() ? whatIsMissing(setting, controls) : "Say what you want to hear.";
  const make = () => {
    if (!way || missing) return;
    startWork(store, "audio", projectId, { does: way.task, prompt: prompt.trim(), ...forModel(setting) });
  };
  return (
    <section className="make-sound" aria-label="Make a sound">
      {way && !isOpen && (
        <Button look="quiet" icon={<Music />} onClick={() => setOpen(true)}>
          Make music or a sound
        </Button>
      )}
      {way && isOpen && (
        <>
          {ways.length > 1 && <SegmentedControl<Task> label="What to make" value={way.task} options={ways.map(({ task, label }) => ({ value: task, label }))} onChange={setChosen} />}
          <textarea className="model-control-field" rows={2} aria-label="What you want to hear" placeholder={way.hint} maxLength={2000} value={prompt} onChange={({ target }) => setPrompt(target.value)} />
          <ModelControls key={way.model.id} controls={controls} setting={setting} onChange={setSetting} projectId={projectId} />
          <Button disabled={missing !== undefined} onClick={make}>
            Make it here ($0)
          </Button>
          <p>{missing ?? `${way.model.name} makes it on this computer.`}</p>
        </>
      )}
      {works.length > 0 && (
        <ul aria-label="Made here">
          {works.slice(-SHOWN).reverse().map((work) => (
            <Made key={work.id} work={work} desk={desk} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Made({ work, desk }: { work: Work; desk: Desk }) {
  const input = work.input as AudioInput;
  const result = work.status === "succeeded" ? audioResult.safeParse(work.result).data : undefined;
  const assetId = result && "assetId" in result ? result.assetId : undefined;
  const asset = useSelect((store) => store.get("asset", assetId));
  const words = "prompt" in input && input.prompt ? input.prompt : "A sound";
  if (isGoing(work)) {
    return (
      <li>
        <span>{words}</span>
        <span className="data" role="status">
          {work.progress?.message ?? "Next in line"}
        </span>
      </li>
    );
  }
  if (!asset) return work.status === "failed" ? <li><span role="status">{work.error ?? "It didn’t work. Try it again."}</span></li> : null;
  const use = () => {
    const { frame } = desk.player;
    if (input.does === "music") {
      desk.change(`Try ${bareName(asset.data.name)}`, (edit) => addScore(edit, asset.id, asset.data));
      const added = desk.edit?.mix.scores.find((score) => score.assetId === asset.id);
      if (added) desk.player.setScore(added.id);
    } else desk.change(`Put in ${bareName(asset.data.name)}`, (edit) => addEffect(edit, asset.id, frame, Math.max(1, Math.round(((asset.data.durationMs ?? 0) * desk.fps) / 1000))));
  };
  return (
    <li>
      <SampleButton label={`Hear ${words}`} sample={asset} />
      <span>{words}</span>
      <Button look="quiet" aria-label={input.does === "music" ? `Put ${words} under the film` : `Put ${words} in here`} onClick={use}>
        {input.does === "music" ? "Use it" : "Put it in here"}
      </Button>
    </li>
  );
}
