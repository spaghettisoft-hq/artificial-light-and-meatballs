import { useStore } from "../store";
import { Button } from "../ui";
import { askForLines, isLineWork } from "./ask";
import { Doing } from "./Doing";
import { isGoing, useWork } from "./jobs";

/** "More from the crew", under the other ways to say a line. New ones join the list above. */
export function MoreLines({ projectId, beatId }: { projectId: string; beatId: string }) {
  const store = useStore();
  const last = useWork("crew", projectId).findLast((work) => isLineWork(work, beatId));
  if (isGoing(last)) return <Doing work={last} fallback="The crew is trying a few" />;
  return (
    <>
      {last?.status === "failed" && <p className="turn-failed">{last.error}</p>}
      <Button
        look="quiet"
        onClick={(event) => {
          // This button goes away. The caret goes where he can use the arrows on what comes.
          event.currentTarget.closest(".ways")?.querySelector<HTMLElement>(".ways-idea")?.focus();
          askForLines(store, projectId, beatId);
        }}
      >
        More from the crew
      </Button>
    </>
  );
}
