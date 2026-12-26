import { useId } from "react";
import { tidyPaste } from "../home/clean-paste";
import { IDEA_LABEL } from "../idea/IdeaChanged";
import { ideaBox } from "../idea/said";
import { useFilmIdea } from "../idea/use-film-idea";
import { canTalk, leaveWordsOut, TalkButton, TalkNote } from "../memo";
import { writersWords } from "../settings/words";
import { EditableText } from "../shell/EditableText";
import { moveTo } from "../shell/router";
import { useEntity, useSelect } from "../store";
import { Button } from "../ui";
import { useAtWork } from "../writers/at-work";
import { isScript } from "../writers/own-script";
import { startWriters } from "../writers/rounds";
import { startFromScript, startRun } from "../writers/start";

const TAKES = ["See a take on it", "See two takes on it", "See three takes on it"];

/** The other way to begin: the writers make a script of an idea, and they read along right here. */
export function WithAlm({ projectId }: { projectId: string }) {
  const writers = useSelect((each) => each.settings.now.writers.length);
  const idea = useEntity("project", projectId)?.data.idea ?? "";
  const atWork = useAtWork(projectId);
  const title = useId();
  return (
    <section className="begin-way" aria-labelledby={title}>
      <h2 id={title}>Build it with ALM</h2>
      {/* Two of them at once would write over each other, so while they are at it he can only go back to them. */}
      {atWork ? (
        <>
          {idea && <p className="begin-idea">{idea}</p>}
          <div className="begin-acts">
            <Button onClick={() => moveTo({ view: atWork.view })}>{atWork.view === "pitches" ? "Back to the pitches" : "Back to the writers"}</Button>
          </div>
        </>
      ) : (
        <Idea projectId={projectId} idea={idea} writers={writers} />
      )}
    </section>
  );
}

function Idea({ projectId, idea, writers }: { projectId: string; idea: string; writers: number }) {
  // Holding the key is for the script, unless the caret is in here.
  const { field, talking, talk, start, isStarting, onText } = useFilmIdea(projectId, false);
  const isEmpty = idea.trim() === "";
  const looksWritten = isScript(idea);
  return (
    <>
      <div className="begin-idea">
        <EditableText kind="project" id={projectId} field="idea" fieldRef={field} label={IDEA_LABEL} placeholder="What’s the idea?" multiline onSubmit={() => !isEmpty && start(startRun)} onPaste={tidyPaste} onText={onText} />
        {canTalk() && <TalkButton talking={talking} isSending={isStarting} onTalk={talk.start} onStay={talk.stay} onHush={talk.stop} />}
      </div>
      <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(ideaBox(projectId))} />
      <p>{writersWords(writers)}, one script and a drawing for every scene. You can walk away.</p>
      <div className="begin-acts">
        {looksWritten && (
          <Button look="primary" onClick={() => start(startFromScript)}>
            Use it as the script, without the writers
          </Button>
        )}
        <Button look={isEmpty || looksWritten ? "plain" : "primary"} disabled={isEmpty} onClick={() => start(startRun)}>
          Start the writers
        </Button>
        <Button look="quiet" disabled={isEmpty} onClick={() => start((store, id) => startWriters(store, id), "pitches")}>
          {TAKES[writers - 1]}
        </Button>
      </div>
    </>
  );
}
