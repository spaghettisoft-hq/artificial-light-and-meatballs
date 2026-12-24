import { useEffect, useLayoutEffect, useState } from "react";
import { goodOf, sayAllGood, SAYS_YES } from "../cards/all-good";
import { CardStack } from "../cards/CardStack";
import { useCards } from "../cards/use-cards";
import { CastingStack } from "../casting/CastingStack";
import { NewPeople } from "../casting/NewPeople";
import { castingFor } from "../casting/casting";
import { undecided } from "../casting/people";
import { useRun } from "../production/going";
import { leaveCard } from "../project/stage-flight";
import { focusCaret } from "../script/fields";
import { openScene } from "../script/open";
import { PlayButton } from "../script/PlayButton";
import { RunningTime } from "../script/RunningTime";
import { useSceneCommands } from "../script/scene-commands";
import { SceneBreaks } from "../script/SceneBreaks";
import { ScriptPage } from "../script/ScriptPage";
import { ScriptSurface } from "../script/ScriptSurface";
import { useScript } from "../script/ui-state";
import { NextRoom } from "../shell/NextRoom";
import { go, here, hrefTo, moveTo, useSpot } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { useEntity, useSceneIds, useSelect, useStore } from "../store";
import { isLocked, scenesOf } from "../story/read";
import { Button, SegmentedControl, Skeleton } from "../ui";
import { BeforeScenes } from "./BeforeScenes";
import { drawItems, DrawPrice } from "./Draw";
import { Hold } from "./hold/Hold";
import { useHold } from "./hold/model";
import { useHolding } from "./hold/use-holding";
import { RunLine } from "./RunLine";
import { ScenePanel } from "./ScenePanel";
import { SelectionBar } from "./SelectionBar";
import { Selection } from "./selection";
import { ShotList } from "./ShotList";
import { type Density, Wall } from "./Wall";
// Last, because it builds on the script's own styles.
import "./board.css";
import "./run.css";
import "./tune.css";
import { does } from "../ui/is";

const VIEWS = [
  { value: "wall", label: "Wall" },
  { value: "outline", label: "Outline" },
  { value: "script", label: "Script" },
  { value: "dialogue", label: "Dialogue" },
  { value: "shots", label: "Shots" },
] as const;
type View = (typeof VIEWS)[number]["value"];

const viewIn = (value: string | undefined): View => VIEWS.find((each) => each.value === value)?.value ?? "wall";

const currentScene = () => {
  const place = here();
  return place.kind === "project" ? place.at.scene : undefined;
};

/** The film as a wall of frames. The other views are the same scenes with less, or more, showing. */
export default function BoardRoom({ projectId }: { projectId: string }) {
  const ids = useSceneIds(projectId);
  const isHere = useSelect((each) => each.hasProject(projectId));
  const isInCards = useSpot((at) => at.view === "cards");
  const isCasting = useSpot((at) => at.view === "casting");
  if (isCasting && isHere) return <CastingStack projectId={projectId} />;
  // Outside of the script, which goes along with the film as it plays. A card stays where it is.
  if (isInCards && isHere && ids.length > 0) return <CardStack projectId={projectId} />;
  return (
    <ScriptSurface projectId={projectId} className="board-room" moreForScene={drawItems}>
      <Board projectId={projectId} />
    </ScriptSurface>
  );
}

function Board({ projectId }: { projectId: string }) {
  const store = useStore();
  const ids = useSceneIds(projectId);
  const view = useSpot((at) => viewIn(at.view));
  const opened = useSpot((at) => at.open);
  const sceneId = useSpot((at) => (at.open ? at.scene : undefined));
  const scene = useEntity("scene", sceneId);
  const [selection] = useState(() => new Selection());
  const isHere = useSelect((store) => store.hasProject(projectId));
  const isOpen = scene !== undefined;
  // He says yes to every scene before he shoots, so one way on shows at a time. A talk is rehearsed as it is.
  const hasOpen = useSelect((store) => store.get("project", projectId)?.data.type === "commercial" && !scenesOf(store, projectId).every(isLocked));
  const isFilm = useSelect((store) => store.get("project", projectId)?.data.type === "commercial");
  const canAll = useCards(() => hasOpen && goodOf(store, projectId).ids.length > 0);
  // Whoever is new comes first, because their scenes wait.
  const hasNew = useSelect((store) => undecided(store, projectId).length > 0);
  /** Nobody is waiting for him, and he can still go back to the people of this film, such as with a photo he has found since. */
  const people = useCards(() => { const { stack } = castingFor(store, projectId); return stack.some(({ state, isAgain, trouble }) => state === "waiting" && (isAgain || trouble)) || undecided(store, projectId).length > 0 ? undefined : stack[0]?.id; });
  // More scenes can come while they write.
  const run = useRun(projectId);
  const isWriting = run?.state === "going" && run.step !== "drawings";

  const { root } = useScript();
  const targets = () => {
    if (!isOpen && selection.current().size > 0) return ids.filter((id) => selection.has(id));
    const current = currentScene();
    return current ? [current] : [];
  };
  useSceneCommands(targets, (id) => {
    if (isOpen) openScene(id);
    // A new scene is ready to name, on its card or in its panel.
    requestAnimationFrame(() => root.current && focusCaret(root.current, { id, field: "title", at: 0 }));
  });
  useEffect(() => selection.keep(ids), [selection, ids]);
  // Leaving for the script, the picture he was on goes along.
  useLayoutEffect(() => () => leaveCard(currentScene()), []);

  const { hold, landing, onShow, onEnd } = useHolding(useHold(projectId), ids.length > 0, view === "wall");
  if (ids.length === 0 && !hold) return isHere ? <BeforeScenes projectId={projectId} /> : <Loading />;
  return (
    <>
      {hold && <Hold key={hold.run} projectId={projectId} hold={hold} isLanding={landing !== undefined} onShow={onShow} onEnd={onEnd} />}
      {ids.length > 0 && (
        <>
          {scene && <ScenePanel scene={scene} ids={ids} what={opened === "history" ? "history" : "scene"} />}
          <div className="board" data-view={view} data-landing={landing} hidden={isOpen}>
            <header className="board-head">
              <SegmentedControl label="View" value={view} options={VIEWS} onChange={(value) => moveTo({ view: value === "wall" ? undefined : value })} />
              <RunLine projectId={projectId} />
              {!isWriting && canAll && <Button look="quiet" className="all-good" onClick={() => sayAllGood(store, projectId)} {...does(SAYS_YES)}>They’re all good</Button>}
              {!isWriting && people && <Button look="quiet" className="people-way" onClick={() => moveTo({ view: "casting", card: people })}>The people</Button>}
              {!isWriting && <Button look={hasOpen && !hasNew ? "primary" : "quiet"} className="cards-way" onClick={() => go(hrefTo({ view: "cards" }))}>Go through them</Button>}
              <span className="board-end">
                <PlayButton projectId={projectId} />
                <RunningTime projectId={projectId} />
                <SceneBreaks projectId={projectId} />
                {!hasOpen && <NextRoom {...(isFilm && { look: "primary" })} />}
              </span>
            </header>
            <Lens view={view} ids={ids} projectId={projectId} selection={selection} isShown={!isOpen} />
          </div>
          <DrawPrice projectId={projectId} />
          {!isOpen && <SelectionBar selection={selection} />}
        </>
      )}
    </>
  );
}

type LensProps = { view: View; ids: readonly string[]; projectId: string; selection: Selection; isShown: boolean };

function Lens({ view, ids, projectId, selection, isShown }: LensProps) {
  if (view === "shots") return <ShotList ids={ids} />;
  if (view === "script" || view === "dialogue") return <Script key={view} projectId={projectId} view={view} />;
  const density: Density = view;
  return <Wall ids={ids} density={density} selection={selection} isShown={isShown} top={<NewPeople projectId={projectId} />} />;
}

function Script({ projectId, view }: { projectId: string; view: "script" | "dialogue" }) {
  const scroll = useKeptScroll(`${projectId}/board/${view}`);
  return (
    <div className="room-scroll" ref={scroll}>
      <NewPeople projectId={projectId} />
      <ScriptPage dialogue={view === "dialogue"} />
    </div>
  );
}

function Loading() {
  return (
    <div className="scene-wall wall-loading">
      {[1, 2, 3, 4, 5, 6].map((card) => (
        <Skeleton key={card} height="240px" />
      ))}
    </div>
  );
}
