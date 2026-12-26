import { useEffect, useState } from "react";
import { Doing } from "../crew/Doing";
import { isGoing } from "../crew/jobs";
import { FilmIdea } from "../idea/FilmIdea";
import { NextRoom } from "../shell/NextRoom";
import { moveTo, useSpot } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { useSelect } from "../store";
import { scenesOf } from "../story/read";
import { Button } from "../ui";
import PitchRoom from "../writers/PitchRoom";
import { isOneLongScene } from "../writers/own-script";
import { useWritingUp, WritingUp } from "../writers/WritingUp";
import { Hold } from "./hold/Hold";
import { useHold } from "./hold/model";
import { useHolding } from "./hold/use-holding";
import { PlayButton } from "./PlayButton";
import { RunningTime } from "./RunningTime";
import { hasLanded, SceneBreaks } from "./SceneBreaks";
import { useSceneCommands } from "./scene-commands";
import { ScriptPage } from "./ScriptPage";
import { ScriptSurface } from "./ScriptSurface";
import { focusCaret } from "./fields";
import { useScript } from "./ui-state";

/** What fits over the empty script. */
const LINE = 220;

/** `blank` is the empty page he asked for, also when something else could be shown. A view of another room is none of these. */
const VIEWS = ["pitches", "idea", "blank"] as const;
const viewIn = (view: string | undefined) => VIEWS.find((each) => each === view);

/** Where the words are: the idea, the writers at work on it, the pitches, and then the script. He is never sent anywhere else for them. */
export default function WriteRoom({ projectId }: { projectId: string }) {
  const view = useSpot((at) => viewIn(at.view));
  const hasPitches = useSelect((store) => store.list("pitch", projectId).length > 0);
  const hasScript = useSelect((store) => scenesOf(store, projectId).length > 0);
  const writing = useWritingUp(projectId);
  const { hold, landing, onShow, onEnd } = useHolding(useHold(projectId), hasScript, view === undefined);
  // Until the film is here, its script may still come.
  const isHere = useSelect((store) => store.hasProject(projectId));
  const isWaiting = isHere && view === undefined && !hasScript && !writing && !hold;
  const goesToPitches = isWaiting && hasPitches;
  // Nobody has begun on it, so his words are the idea. A short one is over the empty script.
  const isLong = useSelect((store) => (store.get("project", projectId)?.data.idea?.trim().length ?? 0) > LINE);
  // On the empty script the idea can be written too, and nobody is taken away in the middle of a sentence for it.
  const [begunOn, setBegunOn] = useState<string>();
  const isOnBlank = isWaiting && !isLong && !hasPitches;
  if (isOnBlank && begunOn !== projectId) setBegunOn(projectId);
  const goesToIdea = isWaiting && isLong && !hasPitches && begunOn !== projectId;
  useEffect(() => {
    if (goesToPitches) moveTo({ view: "pitches" });
    if (goesToIdea) moveTo({ view: "idea" });
  }, [goesToPitches, goesToIdea]);
  if (view === "idea" || goesToIdea) return <FilmIdea projectId={projectId} />;
  if (view === "pitches" || goesToPitches) return <PitchRoom projectId={projectId} />;
  const isHeld = hold !== undefined && view === undefined;
  // He may choose the blank page at any time, also while they write.
  if (!isHeld && !hasScript && view !== "blank" && writing) return <WritingUp projectId={projectId} work={writing} />;
  return (
    <ScriptSurface projectId={projectId} className="write-room">
      {isHeld && <Hold key={hold.run} projectId={projectId} hold={hold} isLanding={landing !== undefined} onShow={onShow} onEnd={onEnd} />}
      {(!isHeld || hasScript) && <Script projectId={projectId} hasPitches={hasPitches} landing={landing} />}
    </ScriptSurface>
  );
}

type ScriptProps = { projectId: string; hasPitches: boolean; /** What the writers wrote is on its way to its place on the page. */ landing: "covered" | "shown" | undefined };

/** The script, and nothing else. The film's length sits quietly at the top. */
function Script({ projectId, hasPitches, landing }: ScriptProps) {
  const scroll = useKeptScroll(`${projectId}/write`);
  const work = useWritingUp(projectId);
  // Its scenes are there already, and the rest of the job is about the drawings.
  const isWriting = useSelect((store) => isGoing(work) && !hasLanded(store, projectId, work));
  const hasScript = useSelect((store) => scenesOf(store, projectId).length > 0);
  const isUncut = useSelect((store) => isOneLongScene(store, projectId));
  const hasIdea = useSelect((store) => Boolean(store.get("project", projectId)?.data.idea?.trim()));
  return (
    <div className="write-page" data-landing={landing}>
      <div className="write-head">
        {isWriting && work ? (
          <Doing work={work} fallback="Writing a new script" />
        ) : (
          hasPitches && (
            <Button look="quiet" className="write-pitches" onClick={() => moveTo({ view: "pitches" })}>
              Pitches
            </Button>
          )
        )}
        {hasIdea && !isWriting && (
          <Button look="quiet" className="write-pitches" onClick={() => moveTo({ view: "idea" })}>
            Idea
          </Button>
        )}
        {/* At the top, because a script that is one long scene has its end far below. */}
        {!isWriting && <SceneBreaks projectId={projectId} />}
        <PlayButton projectId={projectId} />
        <RunningTime projectId={projectId} />
        {hasScript && !isWriting && <NextRoom look={isUncut ? "quiet" : "primary"} />}
      </div>
      <WriteKeys />
      <div className="room-scroll" ref={scroll}>
        <ScriptPage />
      </div>
    </div>
  );
}

function WriteKeys() {
  const { root } = useScript();
  useSceneCommands(undefined, (id) => {
    // The new scene is on the page after the next render.
    requestAnimationFrame(() => root.current && focusCaret(root.current, { id, field: "title", at: 0 }));
  });
  return null;
}
