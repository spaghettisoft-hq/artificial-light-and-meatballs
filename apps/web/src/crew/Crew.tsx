import "./crew.css";
import { useEffect, useRef, useState } from "react";
import { projectHref } from "../shell/router";
import { useSelect, useStore } from "../store";
import { keepLocal, readLocal } from "../store/local";
import { scenesOf } from "../story/read";
import { Button, InlineText } from "../ui";
import { type Answer, answerOf, askCrew, isAside, undoAnswer } from "./ask";
import { Doing } from "./Doing";
import { isGoing, useWork, type Work } from "./jobs";

/** What fills the panel: what he asked, what was done, and a place to ask again. */
export default function Crew({ projectId }: { projectId: string | null }) {
  if (!projectId) return <p className="crew-empty">The crew works on one project at a time. Open one, then say what you want.</p>;
  return <Talk key={projectId} projectId={projectId} />;
}

function Talk({ projectId }: { projectId: string }) {
  const turns = useWork("crew", projectId).filter((work) => !isAside(work));
  const log = useRef<HTMLOListElement>(null);
  const last = turns.at(-1);
  const lastEdit = turns.findLast((work) => (answerOf(work)?.changeIds.length ?? 0) > 0);
  const news = `${turns.length}/${last?.status}`;
  useEffect(() => {
    const list = log.current;
    if (list && news) list.scrollTop = list.scrollHeight;
  }, [news]);
  return (
    <div className="talk">
      {turns.length === 0 ? (
        <p className="crew-empty">Say it the way you’d say it on set. “Cut the second joke.” “Make her angrier in scene 2.” “What does this need?”</p>
      ) : (
        <ol className="talk-log" ref={log} aria-live="polite">
          {turns.map((work) => (
            <Turn key={work.id} work={work} projectId={projectId} isLast={work === last} canUndo={work === lastEdit} />
          ))}
        </ol>
      )}
      <Ask projectId={projectId} />
    </div>
  );
}

type TurnProps = { work: Work; projectId: string; isLast: boolean; canUndo: boolean };

function Turn({ work, projectId, isLast, canUndo }: TurnProps) {
  const store = useStore();
  const answer = answerOf(work);
  const prompt = String(work.input.prompt ?? "");
  return (
    <li className="turn">
      <p className="turn-asked">{prompt}</p>
      {isGoing(work) && <Doing work={work} />}
      {answer && <p className="turn-reply">{answer.reply}</p>}
      {answer && answer.changeIds.length > 0 && <Changed answer={answer} projectId={projectId} canUndo={canUndo} />}
      {work.status === "failed" && (
        <>
          <p className="turn-failed">{work.error}</p>
          {isLast && <Button onClick={() => askCrew(store, projectId, prompt)}>Ask again</Button>}
        </>
      )}
    </li>
  );
}

/** Where it changed something, and one button that takes all of it back. */
function Changed({ answer, projectId, canUndo }: { answer: Answer; projectId: string; canUndo: boolean }) {
  const store = useStore();
  const isUndone = useSelect((each) => answer.changeIds.every((id) => each.isTakenBack(id)));
  const numbers = useSelect((each) => scenesOf(each, projectId).map(({ id }) => id));
  const places = [...new Map(answer.places.map((place) => [`${place.label}/${place.sceneId}`, place])).values()];
  return (
    <div className="turn-changed" data-undone={isUndone ? "" : undefined}>
      <ul>
        {places.map(({ label, sceneId }) => {
          const number = sceneId ? numbers.indexOf(sceneId) + 1 : 0;
          return (
            <li key={`${label}/${sceneId}`}>
              {sceneId && number > 0 ? (
                <a href={projectHref(projectId, { scene: sceneId })}>
                  {label}
                  <span className="data">Scene {number}</span>
                </a>
              ) : (
                label
              )}
            </li>
          );
        })}
      </ul>
      {isUndone ? (
        <span className="turn-undone">Taken back</span>
      ) : (
        canUndo && (
          <Button look="quiet" keys="mod+z" onClick={() => void undoAnswer(store, answer)}>
            Undo
          </Button>
        )
      )}
    </div>
  );
}

const DRAFT = "alm.ask.";

function Ask({ projectId }: { projectId: string }) {
  const store = useStore();
  // Half a sentence survives a crash, and leaves in the same step as the request with it.
  const [text, setText] = useState(() => readLocal(DRAFT + projectId) ?? "");
  const type = (next: string) => {
    setText(next);
    keepLocal(DRAFT + projectId, next || null);
  };
  const send = () => {
    if (!text.trim()) return;
    askCrew(store, projectId, text.trim());
    type("");
    // The field keeps the caret, and a focused field is never emptied from outside.
    if (field.current) field.current.value = "";
  };
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <form
      className="crew-ask"
      data-own-undo=""
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <InlineText ref={field} label="Ask the crew" placeholder="Ask for anything" value={text} onChange={type} onSubmit={send} />
    </form>
  );
}
