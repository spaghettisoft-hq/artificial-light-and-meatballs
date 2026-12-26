import { EmptyReview } from "../art";
import { useRun } from "../production/going";
import { projectHref } from "../shell/router";
import { useEntity } from "../store";
import { EmptyState } from "../ui";

/** The wall before anything hangs on it. The words come from Script, so all it has is the way there. */
export function BeforeScenes({ projectId }: { projectId: string }) {
  const idea = useEntity("project", projectId)?.data.idea?.trim();
  const state = useRun(projectId)?.state;
  const isWriting = state === "going" || state === "waiting";
  return (
    <EmptyState
      art={<EmptyReview size="100%" />}
      line={isWriting ? "The script is still being written. Its scenes hang here once it’s done." : "Nothing to hang on the wall yet. The script puts it there."}
      action={
        <a className="button button-primary" href={projectHref(projectId, {}, "script")}>
          {isWriting ? "Watch them write" : idea ? "Go to the script" : "Write the first line"}
        </a>
      }
    />
  );
}
