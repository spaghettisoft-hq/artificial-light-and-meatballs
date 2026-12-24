import { Doing } from "../crew/Doing";
import { isGoing } from "../crew/jobs";
import { useCommands } from "../shell/commands";
import { useSelect, useStore } from "../store";
import { scenesOf } from "../story/read";
import { Button } from "../ui";
import { breakIntoScenes, isOneLongScene } from "../writers/own-script";
import { useWritingUp } from "../writers/WritingUp";

/** For a whole script that is still one scene: one press, and the wall has something to show. */
export function SceneBreaks({ projectId }: { projectId: string }) {
  const store = useStore();
  const isLong = useSelect((each) => isOneLongScene(each, projectId));
  const work = useWritingUp(projectId);
  const isBusy = isGoing(work);
  const hasLanded = useSelect((each) => work !== undefined && scenesOf(each, projectId).some(({ id }) => id.slice(0, 13) === work.id.slice(0, 13)));
  const start = () => breakIntoScenes(store, projectId, "script");
  useCommands(isLong && !isBusy ? [{ id: "break-scenes", title: "Break it into scenes", group: "Script", words: "split storyboard cut up", run: start }] : []);
  // The scenes are there, and the job only starts the drawings. The scenes have the time of the job in their ids.
  if (isBusy && hasLanded) return null;
  if (isBusy) return <Doing work={work} fallback={"from" in work.input ? "Breaking it into scenes" : "Writing a new script"} />;
  if (!isLong) return null;
  return (
    <>
      {work && "from" in work.input && <span className="turn-failed">{work.error}</span>}
      <Button look="primary" onClick={start}>
        Break it into scenes
      </Button>
    </>
  );
}
