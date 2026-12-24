import { useEffect } from "react";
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
import { useWritingUp, WritingUp } from "../writers/WritingUp";
import { PlayButton } from "./PlayButton";
import { RunningTime } from "./RunningTime";
import { SceneBreaks } from "./SceneBreaks";
import { useSceneCommands } from "./scene-commands";
import { ScriptPage } from "./ScriptPage";
import { ScriptSurface } from "./ScriptSurface";
import { focusCaret } from "./fields";
import { useScript } from "./ui-state";

/** What fits over the empty script. */
const LINE = 220;

/** Where the words are: the idea, the pitches until one is picked, and then the script. */
export default function WriteRoom({ projectId }: { projectId: string }) {
  const view = useSpot((at) => at.view);
  const hasPitches = useSelect((store) => store.list("pitch", projectId).length > 0);
  const hasScript = useSelect((store) => scenesOf(store, projectId).length > 0);
  const writing = useWritingUp(projectId);
  const goesToPitches = view === undefined && hasPitches && !hasScript && !writing;
  // Nobody has begun on it, so his words are the idea. A short one is over the empty script.
  const isLong = useSelect((store) => (store.get("project", projectId)?.data.idea?.trim().length ?? 0) > LINE);
  const goesToIdea = view === undefined && isLong && !hasPitches && !hasScript && !writing;
  useEffect(() => {
    if (goesToPitches) moveTo({ view: "pitches" });
    if (goesToIdea) moveTo({ view: "idea" });
  }, [goesToPitches, goesToIdea]);
  if (view === "idea" || goesToIdea) return <FilmIdea projectId={projectId} />;
  if (view === "pitches" || goesToPitches) return <PitchRoom projectId={projectId} />;
  // After a failure he may still choose the blank page. Not "script", because the storyboard has a view of that name.
  const isWritingUp = !hasScript && (isGoing(writing) || (writing && view !== "blank"));
  return isWritingUp ? <WritingUp projectId={projectId} work={writing} /> : <Script projectId={projectId} hasPitches={hasPitches} />;
}

/** The script, and nothing else. The film's length sits quietly at the top. */
function Script({ projectId, hasPitches }: { projectId: string; hasPitches: boolean }) {
  const scroll = useKeptScroll(`${projectId}/write`);
  const writing = useWritingUp(projectId);
  const hasScript = useSelect((store) => scenesOf(store, projectId).length > 0);
  const hasIdea = useSelect((store) => Boolean(store.get("project", projectId)?.data.idea?.trim())) && hasScript;
  return (
    <ScriptSurface projectId={projectId} className="write-room">
      <div className="write-head">
        {isGoing(writing) ? (
          <Doing work={writing} fallback="Writing a new script" />
        ) : (
          hasPitches && (
            <Button look="quiet" className="write-pitches" onClick={() => moveTo({ view: "pitches" })}>
              Pitches
            </Button>
          )
        )}
        {hasIdea && !isGoing(writing) && (
          <Button look="quiet" className="write-pitches" onClick={() => moveTo({ view: "idea" })}>
            Idea
          </Button>
        )}
        {/* At the top, because a script that is one long scene has its end far below. */}
        {!isGoing(writing) && <SceneBreaks projectId={projectId} />}
        <PlayButton projectId={projectId} />
        <RunningTime projectId={projectId} />
      </div>
      <WriteKeys />
      <div className="room-scroll" ref={scroll}>
        <ScriptPage />
        {hasScript && !isGoing(writing) && (
          <p className="next-room">
            <NextRoom />
          </p>
        )}
      </div>
    </ScriptSurface>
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
