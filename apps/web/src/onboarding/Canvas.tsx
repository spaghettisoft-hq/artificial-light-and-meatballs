import { Suspense } from "react";
import { Projectionist, type ProjectionistState } from "../art";
import { usePlayerState, useProjectFilm } from "../player";
import type { OnboardingStep } from "../protocol/settings";
import { Boundary } from "../shell/Boundary";
import { film, lazily } from "../shell/rooms";
import { useSelect } from "../store";
import starter from "./starter.webp";

type CanvasProps = {
  /** Undefined until all of the film is on this device. */
  projectId: string | undefined;
  at: OnboardingStep;
};

/** Their film on black, and the Projectionist beside it. His light ends where the canvas begins. */
export function Canvas({ projectId, at }: CanvasProps) {
  return (
    <>
      <section className="welcome-canvas" aria-label="Your film">
        {projectId ? <Film projectId={projectId} /> : <img className="welcome-preview" src={starter} alt="A cat beside a plate of spaghetti, with sauce on its chin. There is a dent where the meatball was." />}
      </section>
      <div className="welcome-projector">{projectId ? <Operator projectId={projectId} at={at} /> : <Projectionist state="idle" size="100%" />}</div>
    </>
  );
}

function Film({ projectId }: { projectId: string }) {
  const Stage = lazily(film.Stage);
  const Strip = lazily(film.Strip);
  return (
    <Boundary what="The picture">
      <Suspense>
        <div className="welcome-stage">
          <Stage projectId={projectId} />
        </div>
        <div className="welcome-strip">
          <Strip projectId={projectId} />
        </div>
      </Suspense>
    </Boundary>
  );
}

const RESTING: Record<OnboardingStep, ProjectionistState> = { picture: "looking", change: "looking", writer: "waiting", iterate: "looking", shoot: "done" };

function Operator({ projectId, at }: { projectId: string; at: OnboardingStep }) {
  const { status } = usePlayerState(useProjectFilm(projectId).player);
  const isFetching = useSelect(({ tools }) => tools.now?.entries.some((entry) => entry.status === "downloading") ?? false);
  return <Projectionist state={status === "playing" ? "projecting" : isFetching ? "threading" : RESTING[at]} size="100%" />;
}
