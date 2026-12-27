import "./welcome.css";
import { type ReactNode, useEffect } from "react";
import { type Onboarding, ONBOARDING_STEPS, type OnboardingStep } from "../protocol/settings";
import { useCommands } from "../shell/commands";
import { go } from "../shell/router";
import { undoCommands } from "../shell/undo";
import { same, type Store, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { Canvas } from "./Canvas";
import { begin, factsOf, finish, next, reconcile } from "./flow";
import { idsOf, resumeFilm } from "./starter";
import { Change } from "./steps/Change";
import { Iterate } from "./steps/Iterate";
import { Picture } from "./steps/Picture";
import { Shoot } from "./steps/Shoot";
import { Writer } from "./steps/Writer";
import { ToolsLine } from "./ToolsLine";

/**
 * The first run: what to do on the left, and their own film on the right. Only the place is kept, and what is in the
 * film has the last word. Every step can be left, and what they made stays.
 */
export default function Welcome() {
  const store = useStore();
  const saved = useSelect(({ settings }) => settings.now.onboarding);
  const hasAnswer = useSelect(({ settings }) => settings.told !== null);
  const id = saved?.projectId;
  const isThere = useSelect((each) => each.get("project", id) !== undefined);
  const isWhole = useSelect((each) => id !== undefined && isThere && each.hasProject(id));
  const facts = useSelect((each) => factsOf(each, id ?? ""), same);
  const isOver = saved !== null && saved.status !== "open";

  useEffect(() => {
    // What this device remembers may be older than what the studio has.
    if (hasAnswer && isOver) go("/", { replace: true });
  }, [hasAnswer, isOver]);
  useEffect(() => {
    if (hasAnswer) void resumeFilm(store);
  }, [store, hasAnswer]);
  useEffect(() => {
    store.projectOnScreen = id ?? null;
    return () => {
      store.projectOnScreen = null;
    };
  }, [store, id]);
  useUndo(store, id);

  // Before all of the film is on this device it would look as if something were missing.
  const isKnown = hasAnswer && (!isThere || isWhole);
  if (!isKnown || isOver) return <div className="welcome" aria-busy="true" />;
  const now = reconcile(saved ?? begin(), facts);
  const keep = (onboarding: Onboarding) => store.settings.change({ onboarding });
  /** What was saved and what there is by now, because a step may just have made it. */
  const on = (from: OnboardingStep) => {
    const { onboarding } = store.settings.now;
    if (!onboarding || onboarding.status !== "open") return;
    const latest = factsOf(store, onboarding.projectId);
    const current = reconcile(onboarding, latest);
    if (current.at === from) {
      keep(next(current, latest));
    } else if (ONBOARDING_STEPS.indexOf(from) < ONBOARDING_STEPS.indexOf(current.at) && !same(current, onboarding)) {
      // Somebody who only had to restore an earlier step goes back to where they were, never past it.
      keep(current);
    }
  };
  const skip = () => {
    keep({ ...now, status: "skipped" });
    go("/");
  };
  const { projectId } = now;
  const steps: Record<OnboardingStep, ReactNode> = {
    picture: <Picture onNext={() => on("picture")} />,
    change: <Change projectId={projectId} isChanged={facts.isChanged} onNext={() => on("change")} />,
    writer: <Writer projectId={projectId} onNext={() => on("writer")} />,
    iterate: <Iterate projectId={projectId} onNext={() => on("iterate")} onFinish={() => keep(finish(now, facts))} />,
    shoot: <Shoot projectId={projectId} onNext={() => on("shoot")} />,
  };
  return (
    <div className="welcome" data-at={now.at}>
      <section className="welcome-guide" aria-label="First steps">
        <header>
          <p className="data" role="status">
            Step {ONBOARDING_STEPS.indexOf(now.at) + 1} of {ONBOARDING_STEPS.length}
          </p>
          <Button look="quiet" onClick={skip}>
            Skip onboarding
          </Button>
        </header>
        <div className="welcome-step" key={now.at}>
          {steps[now.at]}
        </div>
        <ToolsLine />
      </section>
      <Canvas projectId={isWhole ? projectId : undefined} at={now.at} />
    </div>
  );
}

/** Cmd+Z takes back every edit here, and stops where the film itself would go. */
function useUndo(store: Store, projectId: string | undefined): void {
  const start = projectId && idsOf(projectId).change;
  useCommands(
    undoCommands(store).map((command) => ({
      ...command,
      run: () => {
        const isAtStart = store.steps.at(-1)?.changeId === start;
        if (command.id !== "undo" || !start || !isAtStart) command.run();
      },
    })),
  );
}
