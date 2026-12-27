import { useEffect, useId, useRef, useState } from "react";
import { isGoing, stopRun } from "../../crew/jobs";
import { type ProviderInfo, vendorName } from "../../protocol/providers";
import type { Vendor } from "../../protocol/settings";
import { only } from "../../settings/Providers";
import { same, useSelect, useStore } from "../../store";
import { Button } from "../../ui";
import { ConnectCard, useConnection } from "../ConnectCard";
import { Next } from "../Next";
import { addSampleScenes } from "../starter";
import { type Group, groupsOf, infoOf, startWriting, writingOf } from "../writing";

type WriterProps = { projectId: string; onNext: () => void };

/** Two more scenes, from whoever the director chooses — or the rest of "Are You Eating?" for free with no LLM. */
export function Writer({ projectId, onNext }: WriterProps) {
  const store = useStore();
  const work = useSelect((each) => writingOf(each, projectId), same);
  const isWriting = isGoing(work);
  const isDone = work?.status === "succeeded";
  return (
    <>
      <h1>Grow it to three scenes.</h1>
      {isDone ? (
        <>
          <p role="status">Two new scenes are in your film. Yours is as you left it.</p>
          <div className="welcome-ways">
            <Next onPress={onNext}>See the rough cut</Next>
          </div>
        </>
      ) : isWriting ? (
        <>
          <p role="status">{work.progress?.message ?? (work.status === "running" ? "Writing two scenes" : "Waiting for its turn")}</p>
          <p className="welcome-small">They land in your film by themselves, after your own scene. You can also close this and come back.</p>
          <div className="welcome-ways">
            {typeof work.input.run === "string" && <Button onClick={() => void stopRun(store, String(work.input.run))}>Stop</Button>}
            <ByHand onNext={onNext} />
          </div>
        </>
      ) : (
        <Choose projectId={projectId} problem={work?.status === "failed" ? (work.error ?? "That didn’t work out.") : undefined} last={typeof work?.input.writer === "string" ? work.input.writer : undefined} onNext={onNext} />
      )}
    </>
  );
}

const ByHand = ({ onNext }: Pick<WriterProps, "onNext">) => (
  <Button look="quiet" onClick={onNext}>
    I’ll write them
  </Button>
);

/** `last` is who was asked before, for another try. */
function Choose({ projectId, problem, last, onNext }: WriterProps & { problem: string | undefined; last: Vendor | undefined }) {
  const store = useStore();
  const groups = useSelect(groupsOf, same);
  const [chosen, setChosen] = useState<Vendor>();
  const [isBusy, setBusy] = useState(false);
  const [isLoadingSample, setLoadingSample] = useState(false);
  const sampleAbort = useRef<AbortController | null>(null);
  useEffect(() => () => sampleAbort.current?.abort(), []);
  const [first] = groups;
  // Whoever is ready is there already. Of the others none is any better, so they say.
  const vendor = chosen ?? last ?? (first?.isReady ? first.writers[0]?.vendor : undefined);
  const info = infoOf(vendor);
  const connection = useConnection(info);
  const write = async (): Promise<void> => {
    if (!vendor) return;
    setBusy(true);
    await startWriting(store, projectId, vendor);
    setBusy(false);
  };
  const useSamples = async (): Promise<void> => {
    sampleAbort.current?.abort();
    const controller = new AbortController();
    sampleAbort.current = controller;
    setLoadingSample(true);
    const added = await addSampleScenes(store, projectId, { signal: controller.signal });
    if (controller.signal.aborted) return;
    setLoadingSample(false);
    if (added) onNext();
  };
  return (
    <>
      <p>Have a writer add two scenes after yours — or load the rest of “Are You Eating?” right now with no model. Yours stays as it is.</p>
      {problem && <p className="welcome-problem" role="status">{problem}</p>}
      <Writers groups={groups} chosen={vendor} onChoose={setChosen} />
      {info && vendor && (
        <>
          <ConnectCard key={info.id} info={info} connection={connection} />
          <p className="welcome-sent">{whatIsSent(info, vendor)}</p>
        </>
      )}
      <div className="welcome-ways">
        <Button look="primary" disabled={!connection.isReady || isBusy || isLoadingSample} onClick={() => void write()} {...only(`Sends the words of the film to ${info?.label ?? "a writer"}, who adds two scenes to it`)}>
          {info && vendor ? `Have ${vendorName(vendor)} write them` : "Write two scenes"}
        </Button>
        <Button disabled={isBusy || isLoadingSample} onClick={() => void useSamples()}>
          Use sample scenes
        </Button>
        <ByHand onNext={onNext} />
      </div>
    </>
  );
}

/** Who gets what, before anybody gets it. */
function whatIsSent({ isLocal, billing, capabilities }: ProviderInfo, vendor: Vendor): string {
  const name = vendorName(vendor);
  if (isLocal) return `${name} runs on this computer, so nothing of your film leaves it.`;
  return [
    `Once you press the button, ${name} gets the words of this film: its title, its lines and what is written about its scenes. Your picture stays on this computer, and nothing is sent before that.`,
    capabilities.includes("draw") && "It also draws a picture for each new scene, from those words.",
    billing === "metered" && "It is asked once, and only if that fits under your cap.",
  ].filter(Boolean).join(" ");
}

function Writers({ groups, chosen, onChoose }: { groups: readonly Group[]; chosen: Vendor | undefined; onChoose: (vendor: Vendor) => void }) {
  const name = useId();
  const [open, more] = groups[0]?.isReady ? [groups.slice(0, 1), groups.slice(1)] : [groups, []];
  const list = (some: readonly Group[]) =>
    some.map(({ title, writers }) => (
      <fieldset key={title}>
        <legend>{title}</legend>
        {writers.map(({ vendor }) => (
          <label key={vendor}>
            <input type="radio" name={name} value={vendor} checked={vendor === chosen} onChange={() => onChoose(vendor)} />
            {vendorName(vendor)}
          </label>
        ))}
      </fieldset>
    ));
  return (
    <div className="welcome-choice" role="group" aria-label="Who writes">
      {list(open)}
      {more.length > 0 && (
        // Whoever is chosen stays in sight, also when they are back here because it didn't work out.
        <details open={more.some(({ writers }) => writers.some(({ vendor }) => vendor === chosen)) || undefined}>
          <summary>Somebody else</summary>
          {list(more)}
        </details>
      )}
    </div>
  );
}
