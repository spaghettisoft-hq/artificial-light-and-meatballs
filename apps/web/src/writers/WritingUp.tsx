import "./writers.css";
import { useLayoutEffect, useRef } from "react";
import { Doing } from "../crew/Doing";
import { RunLine } from "../board/RunLine";
import { isGoing, useWork, type Work } from "../crew/jobs";
import { arriveAt } from "../motion";
import { moveTo } from "../shell/router";
import { useEntity, useStore } from "../store";
import { Button } from "../ui";
import { breakIntoScenes } from "./own-script";
import { goOn } from "./start";

/** A script that ALM goes on with by itself, up to the drawings. He can stop it, and go on. */
const isInRun = (work: Work | undefined): boolean => typeof work?.input.run === "string";

/** The script being made from a pitch, or the last try when it went wrong or he stopped it and nothing came after it. */
export function useWritingUp(projectId: string): Work | undefined {
  const work = useWork("write", projectId).at(-1);
  return isGoing(work) || work?.status === "failed" || (work?.status === "cancelled" && isInRun(work)) ? work : undefined;
}

/** The page while a pitch or his own script becomes scenes. The words are already on it, so there is something to read. */
export function WritingUp({ projectId, work }: { projectId: string; work: Work }) {
  const pitch = useEntity("pitch", String(work.input.pitchId));
  const store = useStore();
  const { from } = work.input;
  const isHis = from === "idea" || from === "script";
  /** With a run, the drawings come after it. */
  const again = () => (isInRun(work) ? goOn(store, projectId) : breakIntoScenes(store, projectId, "idea"));
  const idea = useEntity("project", projectId)?.data.idea;
  const words = useRef<HTMLParagraphElement>(null);
  const letter = useRef<HTMLElement>(null);
  // They come from the idea box, where they were larger or smaller, and keep their shape on the way.
  useLayoutEffect(() => void (words.current && arriveAt(words.current, `idea:${projectId}`, undefined, letter.current)), [projectId]);
  return (
    <section className="writing-up" aria-busy={isGoing(work)}>
      {isGoing(work) && isInRun(work) && <RunLine projectId={projectId} />}
      {isGoing(work) && !isInRun(work) && <Doing work={work} fallback={isHis ? "Breaking it into scenes" : from === "drafts" ? "Making one script from the drafts" : "Turning the pitch into scenes"} />}
      {!isGoing(work) && (
        <div className="writing-failed">
          {work.status === "cancelled" ? <p>Stopped.</p> : <p className="turn-failed">{work.error}</p>}
          <span>
            {(from !== undefined || work.status === "cancelled") && <Button onClick={again}>{work.status === "cancelled" ? "Go on" : "Try again"}</Button>}
            {from !== undefined ? (
              <Button look="quiet" onClick={() => moveTo({ view: "blank" })}>
                Write it myself
              </Button>
            ) : (
              <Button onClick={() => moveTo({ view: "pitches" })}>Back to the pitches</Button>
            )}
          </span>
        </div>
      )}
      {isHis && (
        <p className="writing-his" ref={words}>
          <i ref={letter} aria-hidden="true" />
          {idea}
        </p>
      )}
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
