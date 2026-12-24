import "./writers.css";
import { Doing } from "../crew/Doing";
import { isGoing, useWork, type Work } from "../crew/jobs";
import { moveTo } from "../shell/router";
import { useEntity, useStore } from "../store";
import { Button } from "../ui";
import { breakIntoScenes } from "./own-script";
import { goOn } from "./start";

/** The script being made from a pitch, or the last try when it went wrong and nothing came after it. */
export function useWritingUp(projectId: string): Work | undefined {
  const work = useWork("write", projectId).at(-1);
  return isGoing(work) || work?.status === "failed" ? work : undefined;
}

/** The page while a pitch or his own script becomes scenes. The words are already on it, so there is something to read. */
export function WritingUp({ projectId, work }: { projectId: string; work: Work }) {
  const pitch = useEntity("pitch", String(work.input.pitchId));
  const store = useStore();
  const { from } = work.input;
  const isHis = from === "idea" || from === "script";
  /** With a run, the drawings come after it. */
  const again = () => (typeof work.input.run === "string" ? goOn(store, projectId) : breakIntoScenes(store, projectId, "idea"));
  const idea = useEntity("project", projectId)?.data.idea;
  return (
    <section className="writing-up" aria-busy={isGoing(work)}>
      {isGoing(work) ? (
        <Doing work={work} fallback={isHis ? "Breaking it into scenes" : from === "drafts" ? "Making one script from the drafts" : "Turning the pitch into scenes"} />
      ) : (
        <div className="writing-failed">
          <p className="turn-failed">{work.error}</p>
          {from !== undefined ? (
            <Button onClick={again}>Try again</Button>
          ) : (
            <Button onClick={() => moveTo({ view: "pitches" })}>Back to the pitches</Button>
          )}
        </div>
      )}
      {isHis && <p className="writing-his">{idea}</p>}
      <h2>{pitch?.data.title}</h2>
      <ol>
        {pitch?.data.lines.map(({ id, speaker, text, action }) => (
          <li key={id}>
            <span className="pitch-speaker">{text ? speaker : ""}</span>
            <span>
              {text}
              {action && <em>{action}</em>}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
