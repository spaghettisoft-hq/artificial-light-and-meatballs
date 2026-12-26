import "./run-line.css";
import { stopRun } from "../crew/jobs";
import { type Step, stepsOf, useRun } from "../production/going";
import type { Run } from "../production/run";
import { useWatchedRun, watchBoard } from "../production/watch";
import { useCommands } from "../shell/commands";
import { projectHref } from "../shell/router";
import { same, useSceneIds, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { lastRound, roundOf } from "../writers/rounds";
import { goOn } from "../writers/start";
import { Draw, drawWithCredits } from "./Draw";

/** One line for all that ALM does by itself with this film: where it is, why it waits, and the one way on. */
export function RunLine({ projectId }: { projectId: string }) {
  const run = useRun(projectId);
  const hasScenes = useSceneIds(projectId).length > 0;
  const watched = useWatchedRun(projectId);
  const store = useStore();
  const isLive = run?.state === "going" || run?.state === "waiting";
  useCommands(run && isLive ? [{ id: "stop-run", title: "Stop making this", group: "Scenes", words: "cancel end writers drawings", run: () => void stopRun(store, run.id) }] : []);
  if (run?.state === "going") return <Steps projectId={projectId} run={run} />;
  if (run?.state === "waiting") return <Waiting projectId={projectId} run={run} />;
  if (!hasScenes) return run ? <Ended projectId={projectId} run={run} /> : null;
  // What it couldn't draw is worth more of his attention than the way to watch it.
  if (run?.state !== "done" || run.missing > 0 || run.drawn === 0 || watched === run.id) return <Draw projectId={projectId} wasStopped={run?.state === "stopped"} />;
  return (
    <p className="run-line" role="status">
      <Drafts projectId={projectId} />
      <Button look="primary" className="run-watch" onClick={() => watchBoard(store, projectId)}>
        Watch it
      </Button>
    </p>
  );
}

type RunProps = { projectId: string; run: Run };

function Steps({ projectId, run }: RunProps) {
  const store = useStore();
  const steps = useSelect((each) => stepsOf(each, projectId, run), same);
  return (
    <div className="run-line">
      <ol className="run-steps" role="status">
        {steps.map((step) => (
          <li key={step.id} data-state={step.state}>
            <StepText projectId={projectId} step={step} />
          </li>
        ))}
      </ol>
      <Button onClick={() => void stopRun(store, run.id)}>Stop</Button>
    </div>
  );
}

function StepText({ projectId, step }: { projectId: string; step: Step }) {
  if (step.id === "drafts" && step.state === "done") return <Drafts projectId={projectId} />;
  return (
    <span key={step.text}>
      {step.text}
      {step.state === "now" && <span className="caret" aria-hidden="true" />}
    </span>
  );
}

/** The drafts it came from are one press away, for as long as he looks at what came of them. */
function Drafts({ projectId }: { projectId: string }) {
  const count = useSelect((store) => {
    const pitches = store.list("pitch", projectId);
    return roundOf(pitches, lastRound(pitches)).filter(({ data }) => data.status !== "failed").length;
  });
  if (count === 0) return null;
  return <a href={projectHref(projectId, { view: "pitches" }, "script")}>{count === 1 ? "1 draft" : `${count} drafts`}</a>;
}

/** Something is used up. It goes on by itself, so the only button is for not waiting. */
function Waiting({ projectId, run }: RunProps) {
  const store = useStore();
  const left = run.of - run.drawn - run.missing - run.waits;
  const pay = async () => {
    // Drawn twice is paid for once too often, so the free one ends first.
    await stopRun(store, run.id);
    drawWithCredits(store, projectId);
  };
  return (
    <p className="run-line" role="status">
      <span>
        {run.why}
        {run.step === "drawings" && ` ${left === 1 ? "1 scene is" : `${left} scenes are`} left.`}
      </span>
      {run.step === "drawings" ? <Button onClick={() => void pay()}>Draw them with credits</Button> : <Button onClick={() => void stopRun(store, run.id)}>Stop</Button>}
    </p>
  );
}

/** It ended before there was a scene. */
function Ended({ projectId, run }: RunProps) {
  const store = useStore();
  const isStopped = run.state === "stopped";
  return (
    <p className="run-line" role="status">
      <span className={isStopped ? undefined : "turn-failed"}>{isStopped ? "Stopped." : (run.why ?? "Nothing came of it.")}</span>
      <Button look="primary" onClick={() => goOn(store, projectId)}>
        {isStopped ? "Go on" : "Try again"}
      </Button>
    </p>
  );
}
