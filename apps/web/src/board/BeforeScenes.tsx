import { useLayoutEffect, useRef, useState } from "react";
import { EmptyReview } from "../art";
import { arriveAt } from "../motion";
import { IdeaChanged } from "../idea/IdeaChanged";
import { useRun } from "../production/going";
import { EditableText } from "../shell/EditableText";
import { projectHref } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { writersWords } from "../settings/words";
import { useEntity, useSelect, useStore } from "../store";
import { Button, EmptyState } from "../ui";
import { startRun } from "../writers/start";
import { RunLine } from "./RunLine";
// Its cards are the ones from the pitches.
import "../writers/writers.css";

/** The wall before anything hangs on it, while nobody writes for it: his idea on top, and the one way on. */
export function BeforeScenes({ projectId }: { projectId: string }) {
  const project = useEntity("project", projectId)?.data;
  const run = useRun(projectId);
  const scroll = useKeptScroll(`${projectId}/board/idea`);
  if (!project?.idea?.trim() && !run) {
    return (
      <EmptyState
        art={<EmptyReview size="100%" />}
        line="Nothing to hang on the wall yet. The script puts it there."
        action={
          <a className="button button-primary" href={projectHref(projectId, {}, "write")}>
            Write the first line
          </a>
        }
      />
    );
  }
  return (
    <div className="pitches before-scenes" ref={scroll}>
      <IdeaOnTop key={projectId} projectId={projectId} />
      {run ? <RunLine projectId={projectId} /> : <Start projectId={projectId} />}
      <IdeaChanged projectId={projectId} />
    </div>
  );
}

/** He kept it for later. */
function Start({ projectId }: { projectId: string }) {
  const store = useStore();
  const { writers } = useSelect((each) => each.settings.now);
  return (
    <p className="run-line">
      <span>{writersWords(writers.length)}, one script and a drawing for every scene. You can walk away.</span>
      <Button look="primary" onClick={() => startRun(store, projectId)}>
        Start
      </Button>
    </p>
  );
}

/** His own words. Something he said out loud can be a page long, so the rest of it waits behind a press. */
function IdeaOnTop({ projectId }: { projectId: string }) {
  const top = useRef<HTMLElement>(null);
  const letter = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);
  const [isLong, setLong] = useState(false);
  // They come from the idea box, where they were larger or smaller, and keep their shape on the way.
  useLayoutEffect(() => void (top.current && arriveAt(top.current, `idea:${projectId}`, undefined, letter.current)), [projectId]);
  useLayoutEffect(() => {
    const words = box.current;
    if (!words || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => setLong(words.scrollHeight > words.clientHeight + 2);
    const observer = new ResizeObserver(measure);
    observer.observe(words);
    if (words.lastElementChild) observer.observe(words.lastElementChild);
    return () => observer.disconnect();
  }, []);
  return (
    <header className="run-idea" ref={top} data-open={isOpen ? "" : undefined} data-long={isLong ? "" : undefined}>
      <div ref={box}>
        <i ref={letter} aria-hidden="true" />
        <EditableText kind="project" id={projectId} field="idea" label="The idea" placeholder="What’s the idea?" multiline />
      </div>
      {(isLong || isOpen) && (
        <Button look="quiet" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          {isOpen ? "Less of it" : "All of it"}
        </Button>
      )}
    </header>
  );
}
