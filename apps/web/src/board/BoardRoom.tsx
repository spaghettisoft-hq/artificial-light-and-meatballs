// First, so that everything of this room comes after it.
import "../production/production.css";
import { useEffect, useLayoutEffect, useState } from "react";
import { goodOf, sayAllGood, SAYS_YES } from "../cards/all-good";
import { CardStack } from "../cards/CardStack";
import { useCards } from "../cards/use-cards";
import { CastingStack } from "../casting/CastingStack";
import { NewPeople } from "../casting/NewPeople";
import { castingFor } from "../casting/casting";
import { undecided } from "../casting/people";
import { useProjectFilm } from "../player";
import { useRun } from "../production/going";
import { leaveCard } from "../project/stage-flight";
import { focusCaret } from "../script/fields";
import { openScene } from "../script/open";
import { PlayButton } from "../script/PlayButton";
import { RunningTime } from "../script/RunningTime";
import { useSceneCommands } from "../script/scene-commands";
import { SceneBreaks } from "../script/SceneBreaks";
import { ScriptSurface } from "../script/ScriptSurface";
import { useScript } from "../script/ui-state";
import { useCommands } from "../shell/commands";
import { NextRoom } from "../shell/NextRoom";
import { go, here, hrefTo, moveTo, useSpot } from "../shell/router";
import { type Store, useEntity, useSceneIds, useSelect, useStore } from "../store";
import { isLocked, type Scene, scenesOf } from "../story/read";
import { Button, SegmentedControl, Skeleton } from "../ui";
import { BeforeScenes } from "./BeforeScenes";
import { CastSetsHeader } from "./CastSetsHeader";
import { directItems, shotsToDirect, shotToDirect } from "./direct";
import { DirectPanel } from "./DirectPanel";
import { drawItems, DrawPrice } from "./Draw";
import { CheckStills } from "./PreShootQa";
import { RunLine } from "./RunLine";
import { toggleGuide, useGuide, useTallShare } from "./safe-zone";
import { ScenePanel } from "./ScenePanel";
import { SelectionBar } from "./SelectionBar";
import { Selection } from "./selection";
import { ShotList } from "./ShotList";
import { useBoardStage } from "./use-board-stage";
import { type Density, Wall } from "./Wall";
// Last, because it builds on the script's own styles.
import "./board.css";
import "./direct.css";
import "./previs.css";
import "./run.css";
import "./tune.css";
import { does } from "../ui/is";

const VIEWS = [
  { value: "wall", label: "Wall" },
  { value: "outline", label: "Outline" },
  { value: "shots", label: "Shots" },
] as const;
type View = (typeof VIEWS)[number]["value"];

/** Any other view, such as the script that was here once, is the wall. */
const viewIn = (value: string | undefined): View => VIEWS.find((each) => each.value === value)?.value ?? "wall";

const currentScene = () => {
  const place = here();
  return place.kind === "project" ? place.at.scene : undefined;
};

const sceneItems = (store: Store, scene: Scene) => [...directItems(store, scene), ...drawItems(store, scene)];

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
    <ScriptSurface projectId={projectId} className="board-room" moreForScene={sceneItems}>
      <Board projectId={projectId} />
    </ScriptSurface>
  );
}

function Board({ projectId }: { projectId: string }) {
  const store = useStore();
  const ids = useSceneIds(projectId);
  const view = useSpot((at) => viewIn(at.view));
  const opened = useSpot((at) => at.open);
  const film = useProjectFilm(projectId);
  const sceneId = useSpot((at) => (at.open ? at.scene : undefined));
  const beatId = useSpot((at) => (at.open === "direct" ? at.beat : undefined));
  const askedId = useSpot((at) => (at.open === "direct" ? at.shot : undefined));
  /** The shot whose camera is being directed. It stays the same one while the film plays on into another scene. */
  const directed = useSelect((each) => {
    if (opened !== "direct") return undefined;
    const shot = each.get("shot", askedId);
    const home = each.get("scene", shot?.data.sceneId ?? sceneId);
    if (home?.projectId !== projectId) return undefined;
    return shotsToDirect(each, home).find(({ id }) => id === shot?.id) ?? shotToDirect(each, home);
  });
  const scene = useEntity("scene", directed?.data.sceneId ?? sceneId);
  const [selection] = useState(() => new Selection());
  const isHere = useSelect((store) => store.hasProject(projectId));
  const isOpen = scene !== undefined;
  const share = useTallShare(projectId);
  const isGuided = useGuide();
  useBoardStage({ film, shot: directed, beatId, share: isOpen && isGuided ? share : undefined });
  useCommands(isOpen && share !== undefined ? [{ id: "safe-zone", title: "Toggle 9:16 safe-zone guide", group: "Scenes", words: "phone tall vertical shorts reels tiktok crop", run: toggleGuide }] : []);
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
    const current = directed?.data.sceneId ?? currentScene();
    return current ? [current] : [];
  };
  useSceneCommands(targets, (id) => {
    if (isOpen) openScene(id);
    // A new scene is ready to name, on its card or in its panel.
    requestAnimationFrame(() => root.current && focusCaret(root.current, { id, field: "title", at: 0 }));
  });
  useEffect(() => selection.keep(ids), [selection, ids]);
  // Leaving for a room with the picture, the one he was on goes along.
  useLayoutEffect(() => () => leaveCard(currentScene()), []);

  if (ids.length === 0) return isHere ? <BeforeScenes projectId={projectId} /> : <Loading />;
  return (
    <>
      {scene && directed ? <DirectPanel film={film} scene={scene} shot={directed} /> : scene && <ScenePanel scene={scene} ids={ids} what={opened === "history" ? "history" : "scene"} />}
      <div className="board" data-view={view} hidden={isOpen}>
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
            {isFilm && !isWriting && <CheckStills projectId={projectId} />}
            {!hasOpen && <NextRoom {...(isFilm && { look: "primary" })} />}
          </span>
        </header>
        <Lens view={view} ids={ids} projectId={projectId} selection={selection} isShown={!isOpen} />
      </div>
      <DrawPrice projectId={projectId} />
      {!isOpen && <SelectionBar selection={selection} />}
    </>
  );
}

type LensProps = { view: View; ids: readonly string[]; projectId: string; selection: Selection; isShown: boolean };

function Lens({ view, ids, projectId, selection, isShown }: LensProps) {
  const bible = <CastSetsHeader projectId={projectId} />;
  if (view === "shots") return <ShotList ids={ids} top={bible} />;
  const density: Density = view;
  return <Wall ids={ids} density={density} selection={selection} isShown={isShown} top={<>{bible}<NewPeople projectId={projectId} /></>} />;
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
