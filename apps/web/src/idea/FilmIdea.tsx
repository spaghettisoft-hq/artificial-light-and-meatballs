import "../home/idea.css";
import "../home/idea-page.css";
import "./idea.css";
import { useEffect, useRef, useState } from "react";
import { canPitch } from "../home/capture";
import { tidyPaste } from "../home/clean-paste";
import { useEndInSight } from "../home/end-in-sight";
import { campaignOf } from "../campaigns/campaigns";
import { usePlaces } from "../campaigns/use-places";
import { PageFoot } from "../home/PageFoot";
import { canTalk, isAllSaid, leaveWordsOut, TalkButton, TalkNote, useTalk } from "../memo";
import { productOf } from "../products/products";
import { EditableText } from "../shell/EditableText";
import { moveTo } from "../shell/router";
import { useEntity, useSelect, useStore } from "../store";
import { scenesOf } from "../story/read";
import { isScript } from "../writers/own-script";
import { startFromScript, startRun } from "../writers/start";
import { IDEA_LABEL, IdeaChanged } from "./IdeaChanged";
import { ideaBox, keepSaid } from "./said";

const to = (label: string, view: string | undefined) => ({ label, onBack: () => moveTo({ view }) });

/** A film's idea on a page of its own, as he left it. Everything he writes there is in the film at once. */
export function FilmIdea({ projectId }: { projectId: string }) {
  const store = useStore();
  const project = useEntity("project", projectId);
  const product = useSelect((each) => productOf(each, each.get("project", projectId)));
  const campaign = useSelect((each) => campaignOf(each, each.get("project", projectId), productOf(each, each.get("project", projectId))?.id));
  const places = usePlaces(projectId, product, campaign);
  const hasBegun = useSelect((each) => each.list("pitch", projectId).length + each.list("job", projectId).filter(({ data }) => data.type === "pitch" || data.type === "write").length + scenesOf(each, projectId).length > 0);
  const hasScript = useSelect((each) => scenesOf(each, projectId).length > 0);
  const hasPitches = useSelect((each) => each.list("pitch", projectId).length > 0);
  const field = useRef<HTMLTextAreaElement>(null);
  const line = useRef<HTMLDivElement>(null);
  // The page begins once the film is on this device.
  useEndInSight(line, project !== undefined);
  /** What was in the field before the newest letters or words. */
  const before = useRef("");
  const { talking, ...talk } = useTalk({ box: ideaBox(projectId), field, save: (all) => keepSaid(store, projectId, before.current, all), isMain: true, hasParagraphs: true });
  /** What he pressed. It waits for the last words he said, or the writers would begin without them. */
  const [next, setNext] = useState<typeof startRun>();
  const isAllHere = isAllSaid(talking);
  useEffect(() => {
    if (!next || !isAllHere) return;
    setNext(undefined);
    // Something is missing, and he should see that before it goes.
    if (talking.isMissing) return;
    next(store, projectId);
    moveTo({ view: undefined });
  }, [next, isAllHere, talking.isMissing, store, projectId]);
  if (!project) return null;
  const { type, idea = "" } = project.data;
  const canStart = canPitch(type) && !hasBegun && idea.trim() !== "";
  const start = (begin: typeof startRun) => {
    talk.stop();
    setNext(() => begin);
  };
  return (
    <div className="idea film-idea" data-page="">
      <div className="idea-line" data-length="page" ref={line}>
        <EditableText
          kind="project"
          id={projectId}
          field="idea"
          fieldRef={field}
          className="idea-text"
          label={IDEA_LABEL}
          placeholder="What’s the idea?"
          multiline
          onSubmit={() => canStart && start(startRun)}
          onPaste={tidyPaste}
          onText={(text, base) => {
            before.current = base;
            talk.follow(base, text);
            return false;
          }}
        />
        {canTalk() && <TalkButton talking={talking} isSending={next !== undefined} onTalk={talk.start} onStay={talk.stay} onHush={talk.stop} />}
      </div>
      <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(ideaBox(projectId))} />
      <IdeaChanged projectId={projectId} />
      <PageFoot
        type={type}
        product={product}
        campaign={campaign}
        products={places}
        canStart={canStart}
        isScript={canStart && isScript(idea)}
        act={canStart ? "Start the writers" : undefined}
        onAct={() => start(startRun)}
        back={hasScript ? to("Back to the script", undefined) : hasPitches ? to("Back to the pitches", "pitches") : hasBegun ? to("Back to the writers", undefined) : to("Write it myself", "blank")}
        onScript={() => start(startFromScript)}
      />
    </div>
  );
}
