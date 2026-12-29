import { Suspense } from "react";
import { Projectionist, type ProjectionistState } from "../art";
import { usePlayerState, useProjectFilm } from "../player";
import type { Work } from "../crew/jobs";
import type { OnboardingStep } from "../protocol/settings";
import { Boundary } from "../shell/Boundary";
import { film, lazily } from "../shell/rooms";
import { useSelect } from "../store";
import { writingOf } from "./writing";
import starter from "./frames/call.webp";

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
        {projectId ? <Film projectId={projectId} /> : <img className="welcome-preview" src={starter} alt="Nonna peers over her glasses at a tablet propped against a tomato can, a steaming red pot on the stove behind her and her astronaut grandson’s portrait on the wall." />}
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

/** While the writers are at it he is too, and he takes a bow when their scenes are there. */
function writersState(status: Work["status"] | undefined): ProjectionistState {
  if (status === "running") return "projecting";
  return status === "succeeded" ? "done" : "waiting";
}

function Operator({ projectId, at }: { projectId: string; at: OnboardingStep }) {
  const { status } = usePlayerState(useProjectFilm(projectId).player);
  const isFetching = useSelect(({ tools }) => tools.now?.entries.some((entry) => entry.status === "downloading") ?? false);
  const writing = useSelect((store) => (at === "writer" ? writingOf(store, projectId)?.status : undefined));
  const resting = writing ? writersState(writing) : RESTING[at];
  return <Projectionist state={status === "playing" || resting === "projecting" ? "projecting" : isFetching ? "threading" : resting} size="100%" />;
}
