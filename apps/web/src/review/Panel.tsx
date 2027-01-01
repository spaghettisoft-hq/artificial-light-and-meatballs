import { useState } from "react";
import { PanelSeat, ThreadingFilm } from "../art";
import { type EntityOf, newId } from "../protocol";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";
import { SEAT_IDS, SEATS } from "./seats";

type PanelProps = {
  projectId: string;
  /** The panel watches a finished render, so this is a cut and never the live film. */
  cut: EntityOf<"cut">;
  /** Findings nobody has decided on yet. */
  hasFindings: boolean;
};

/** Each seat may take six minutes, and they all watch at once. */
const MINUTES = 6;

/**
 * Five agents with one job each watch the cut. This says what that means before it starts. They watch
 * a finished film, so a cut without one is rendered first, in the same step.
 */
export function Panel({ projectId, cut, hasFindings }: PanelProps) {
  const store = useStore();
  const [problem, setProblem] = useState<string | null>(null);
  const isRendered = cut.data.renderAssetId !== undefined;
  const last = useSelect((each) => each.list("job", projectId).findLast(({ data }) => ["panel", "render"].includes(data.type) && data.input.cutId === cut.id));
  const isRunning = last?.data.status === "queued" || last?.data.status === "running";

  const start = (job: { type: "panel"; input: { cutId: string; seats: [] } } | { type: "render"; input: { cutId: string; preset: string } }) => {
    setProblem(null);
    store
      .startJob({ id: newId(), projectId, ...job })
      .catch((error: unknown) => setProblem(error instanceof Error && error.name === "RequestError" ? error.message : "The studio is out of reach. Try again when it is back."));
  };
  const screen = () => start({ type: "panel", input: { cutId: cut.id, seats: [] } });

  if (isRunning) {
    const isScreening = last.data.type === "panel";
    const { fraction, message } = last.data.progress ?? {};
    return (
      <div className="panel" aria-live="polite">
        <ThreadingFilm size={190} title={isScreening ? "The panel is watching" : `Rendering ${cut.data.name}`} {...(fraction !== undefined && { progress: fraction })} />
        <p>{message ?? (isScreening ? "The lights are going down" : "Threading the film")}. You can keep working.</p>
      </div>
    );
  }
  if (hasFindings) return null;
  const failed = problem ?? (last?.data.status === "failed" ? last.data.error : undefined);
  return (
    <div className="panel">
      <ul aria-label="The panel">
        {SEAT_IDS.map((seat) => (
          <li key={seat} data-tip={`${SEATS[seat].title}: “${SEATS[seat].asks}”`}>
            <PanelSeat seat={seat} size={38} title={SEATS[seat].title} />
          </li>
        ))}
      </ul>
      <Button onClick={screen}>
        Show {cut.data.name} to the panel{last?.data.type === "panel" ? " again" : ""}
      </Button>
      <p>{failed ?? `${isRendered ? "Five" : "It is rendered first. Then five"} agents watch it at once, each for one thing. About ${MINUTES} minutes. They find, you decide.`}</p>
      {!isRendered && (
        <Button look="quiet" onClick={() => start({ type: "render", input: { cutId: cut.id, preset: "review" } })}>
          Only render it
        </Button>
      )}
    </div>
  );
}
