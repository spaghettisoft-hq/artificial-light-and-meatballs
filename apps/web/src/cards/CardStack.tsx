import "./cards.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { waitedFor } from "../casting/people";
import { finishUndo } from "../crew/ask";
import { drawingOf } from "../production/drawing";
import { talkingNow, useTalking } from "../memo";
import { usePlayerState, useProjectFilm } from "../player";
import { ratioOf } from "../projects/film-facts";
import { useCommands, useOnlyKeysOf } from "../shell/commands";
import { useCover } from "../shell/cover";
import { go, here, hrefOf, moveTo, useSpot } from "../shell/router";
import { useEntity, useStore } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { ArrowLeft, Check, ChevronLeft, Play, RefreshCw } from "../ui/icons";
import { goodOf, sayAllGood } from "./all-good";
import { boxOf, cardsOf } from "./cards";
import { noteOn, useCardNote } from "./keep";
import { type Gone, Leaving, likenessOf } from "./Leaving";
import { standingOf } from "./note";
import { Rest } from "./Rest";
import { Row } from "./Row";
import { type CardActions, SceneCard } from "./SceneCard";
import { comingOf, failedWish, madeWhen, queueOf, revisionsOf } from "./stack";
import { keepFocus, useHeld } from "./hands";
import { useCards } from "./use-cards";
import { useSwipe } from "./swipe";
import { wantsPicture } from "./ways";
import { does } from "../ui/is";

const GROUP = "Scene by scene";
/** How loud a quiet room is, from 0 to 1. */
const SILENT = 0.08;

/** The film one scene at a time. He says what is off and goes on, and what he asked for comes back to him when it is made. */
export function CardStack({ projectId }: { projectId: string }) {
  const store = useStore();
  const cards = cardsOf(store, projectId);
  const project = useEntity("project", projectId);
  const stack = useCards(() => cards.stack);
  const { player } = useProjectFilm(projectId);
  const isPlaying = usePlayerState(player).status === "playing";
  const at = useSpot((spot) => spot.card);
  const [isWatching, setWatching] = useState(false);
  const shown = stack.find(({ id }) => id === at);
  const scene = useEntity("scene", isWatching ? undefined : shown?.id);
  const [first] = queueOf(stack);
  const isDone = !shown && stack.every(({ state }) => state === "ready");
  const root = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const actions = useRef<CardActions>(null);
  /** Cards he has seen, the last one at the end. */
  const seen = useRef<string[]>([]);
  const [gone, setGone] = useState<Gone[]>([]);
  const [isBefore, setBefore] = useState(false);
  useCover(root);
  useOnlyKeysOf(GROUP);

  useEffect(() => {
    cards.open();
    return () => cards.close();
  }, [cards]);
  // He begins with the one he asked for, or the scene he came from when it waits for him, or else the first one that does.
  useLayoutEffect(() => {
    // A mark on the wall opens its own scene.
    if (shown) return;
    const place = here();
    const from = place.kind === "project" ? queueOf(stack).find((id) => id === place.at.scene) : undefined;
    moveTo({ card: from ?? first });
    // Only when he comes in.
  }, []);
  // With no card up, the next one that is ready opens by itself, unless he is watching the film.
  const isResting = !shown && !isWatching;
  useEffect(() => {
    if (isResting && first && !isPlaying) moveTo({ card: first });
  }, [isResting, first, isPlaying]);

  const note = useCardNote(shown?.id ?? "");
  const talking = useTalking(boxOf(shown?.id ?? ""));
  const failed = useCards(() => scene !== undefined && failedWish(store, scene) !== undefined);
  const wants = useCards(() => scene !== undefined && wantsPicture(store, scene));
  const isBare = useCards(() => wants && scene !== undefined && drawingOf(store, scene) === undefined);
  /** Somebody new in it whom he hasn't said yes to. */
  const waits = useCards(() => (scene && !drawingOf(store, scene) ? waitedFor(store, scene).length > 0 : false));
  const hasGood = useCards(() => goodOf(store, projectId).ids.length > 0);
  const isElsewhere = useCards(() => cards.isElsewhere);
  const lit = litOf();

  /** The button that Return presses. None while nobody can tell what he wants, because a guess would be wrong half the time. */
  function litOf(): "ready" | "again" | "next" | undefined {
    if (shown?.state === "making") return "next";
    const { waiting, isPicture, isUnclear } = standingOf(note);
    if (waiting.length > 0 || talking.waiting > 0) return isPicture || note.marks.length > 0 ? "again" : "ready";
    // He has drawn and is about to say it.
    if (isUnclear) return note.heard.length === 0 && talking.phase === "listening" ? "again" : undefined;
    return isPicture || ((failed || wants) && note.heard.length === 0) ? "again" : "ready";
  }

  const show = (id: string | undefined, isBack = false) => {
    if (!isBack && shown && id !== shown.id) seen.current.push(shown.id);
    player.pause();
    setWatching(false);
    moveTo({ card: id });
  };
  /** The card goes, and the next one is there in the same moment. */
  const leave = (isReady: boolean, become: () => void) => {
    if (!shown || !scene) return;
    const element = card.current;
    const next = queueOf(stack).find((id) => id !== shown.id);
    if (element) {
      const to = row.current?.querySelector(`[data-scene="${CSS.escape(shown.id)}"]`)?.getBoundingClientRect();
      const number = stack.indexOf(shown) + 1;
      const last: Gone = { key: performance.now(), ...likenessOf(element), to, isReady, number, film: project?.data.title ?? "", take: Math.max(1, revisionsOf(store, scene).now + 1) };
      setGone((all) => [...all.slice(-1), last]);
    }
    become();
    show(next);
  };
  const ready = () => shown && shown.state !== "making" && leave(true, () => cards.leave(shown.id, "ready"));
  const again = () => shown && shown.state !== "making" && leave(false, () => cards.leave(shown.id, "again"));
  const later = () => {
    if (!shown) return;
    const { state } = shown;
    // It is the only one that waits for him.
    if (state === "waiting" && queueOf(stack).length === 1) return void card.current?.animate?.([{ translate: "0" }, { translate: "14px" }, { translate: "0" }], { duration: 180 });
    leave(false, () => state === "waiting" && cards.later(shown.id));
  };
  const back = () => {
    const known = new Set(stack.map(({ id }) => id));
    for (let id = seen.current.pop(); id; id = seen.current.pop()) if (known.has(id) && id !== shown?.id) return show(id, true);
  };
  const goOn = () => {
    if (isElsewhere) return cards.goOnHere();
    if (isWatching) return watch(false);
    const place = here();
    if (isDone && place.kind === "project") return go(hrefOf({ ...place, room: project?.data.type === "presentation" ? "rehearse" : "production", at: {} }));
    if (!shown || !lit) return;
    if (lit === "next") return leave(false, () => undefined);
    const { phase, waiting, level } = talkingNow(boxOf(shown.id));
    // With words on their way, whatever they say is what happens. A microphone that is on may have some too.
    const isTalking = waiting > 0 || (phase === "listening" && level > SILENT);
    const isOpen = isTalking || standingOf(noteOn(shown.id)).waiting.length > 0;
    leave(lit === "ready" && !isOpen, () => cards.leave(shown.id, isOpen || phase === "listening" ? "lit" : lit));
  };
  const allGood = () => {
    const { ids } = sayAllGood(store, projectId);
    // What is left comes up, and he sees that nothing else does.
    show(queueOf(stack).find((id) => !ids.includes(id)));
  };
  const watch = (isOn: boolean) => {
    player.pause();
    player.clearRange();
    setWatching(isOn);
  };
  // Once the card is gone, because that stops whatever it played.
  useEffect(() => {
    if (!isWatching) return;
    player.seek(0);
    player.play();
  }, [isWatching, player]);
  const leaveAll = () => (isWatching ? watch(false) : moveTo({ view: undefined, card: undefined, ...(shown && { scene: shown.id, beat: undefined }) }));
  const undo = async () => {
    const step = store.steps.at(-1);
    const last = cards.lastDone;
    // Whatever he did last, on whichever card: in his words, on the picture, in the script or with a whole scene.
    const isOfLast = last?.is === "said" && step && noteOn(last.sceneId).answers?.some(({ changeIds }) => changeIds.includes(step.changeId));
    if (last && (!step || isOfLast || last.at >= madeWhen(step.changeId))) {
      if (last.sceneId !== shown?.id) show(last.sceneId);
      if (last.is === "made") return void cards.unmake();
      if (await cards.takeBack(last.sceneId)) return;
    }
    const undone = store.undo();
    if (!undone) return;
    finishUndo(store, undone);
    // He sees it come back, also when it is on another card.
    const about = undone.ops.map(({ id }) => store.get("scene", id)?.id ?? store.get("beat", id)?.data.sceneId ?? store.get("shot", id)?.data.sceneId).find(Boolean);
    if (about && about !== shown?.id) show(about);
  };

  useCommands([
    { id: "card-on", title: "Press the button that is lit", group: GROUP, keys: "enter", wins: true, run: goOn },
    { id: "card-ready", title: "Ready", group: GROUP, keys: "r", wins: true, run: () => void ready() },
    { id: "card-later", title: "Later", group: GROUP, keys: "l", wins: true, run: later },
    { id: "card-back", title: "Back to the card before", group: GROUP, keys: "arrowleft", wins: true, run: back },
    { id: "card-play", title: "Play the scene", group: GROUP, keys: "space", wins: true, run: () => (actions.current && scene ? actions.current.play() : player.toggle()) },
    { id: "card-other", title: "Another way it could go", group: GROUP, keys: "v", wins: true, run: () => actions.current?.other() },
    { id: "card-write", title: "Write what should change", group: GROUP, keys: "n", wins: true, run: () => actions.current?.write() },
    { id: "card-undo", title: "Take back the last thing", group: GROUP, keys: "mod+z", wins: true, run: () => void undo() },
    { id: "card-leave", title: "The wall", group: GROUP, keys: "escape", wins: true, run: leaveAll },
  ]);
  useHeld("b", setBefore);
  const { swipe, handlers } = useSwipe(card, (way) => (way === "up" ? ready() : way === "side" ? later() : back()));
  const behind = Math.min(2, queueOf(stack).filter((id) => id !== shown?.id).length);

  return (
    <div className="cards" ref={root} role="region" aria-label={GROUP} style={{ "--ratio": project ? ratioOf(project.data) : 16 / 9 }}>
      <nav className="cards-top">
        <BareButton type="button" onPointerDown={keepFocus} onClick={leaveAll}><ChevronLeft /><span>{isWatching ? "The cards" : "Wall"}</span><KeyHint keys="escape" /></BareButton>
        <h1>{project?.data.title}</h1>
        <BareButton type="button" disabled={isWatching} onPointerDown={keepFocus} onClick={() => watch(true)}><Play /><span>The film so far</span></BareButton>
      </nav>
      <Row ref={row} stack={stack} current={scene?.id} since={(id) => comingOf(store, id)?.since} onPick={(id) => id !== scene?.id && show(id)} onAllGood={hasGood ? allGood : undefined} />
      {isElsewhere ? (
        <main className="cards-rest">
          <h2>You have this project open in another window</h2>
          <p>Everything you said there is here too.</p>
          <Button look="primary" keys="enter" onClick={() => cards.goOnHere()}>Go on here</Button>
        </main>
      ) : scene && shown ? (
        <>
          <main className="cards-stage" data-behind={behind} {...handlers}>
            <SceneCard key={scene.id} ref={actions} box={card} scene={scene} number={stack.indexOf(shown) + 1} cards={cards} player={player} isMaking={shown.state === "making"} isBefore={isBefore} swipe={swipe} onDone={goOn} onAdd={(id) => show(id)} />
          </main>
          <footer className="cards-acts">
            <BareButton type="button" className="cards-side" disabled={seen.current.length === 0} onPointerDown={keepFocus} onClick={back}><ArrowLeft />Back<KeyHint keys="arrowleft" /></BareButton>
            {lit === "next" ? (
              <BareButton type="button" className="cards-big" data-lit="" onPointerDown={keepFocus} onClick={goOn}>{waits ? "Waits for them. Next" : "It’s being made. Next"}<KeyHint keys="enter" /></BareButton>
            ) : (
              <>
                <BareButton type="button" className="cards-big" data-lit={lit === "again" ? "" : undefined} onPointerDown={keepFocus} onClick={() => void again()} {...does("Has the picture of this scene drawn, with what the director said about it. It is free")}><RefreshCw />{isBare ? "Draw it" : "Make it again"}{lit === "again" && <KeyHint keys="enter" />}</BareButton>
                <BareButton type="button" className="cards-big" data-lit={lit === "ready" ? "" : undefined} onPointerDown={keepFocus} onClick={() => void ready()} {...does("Approves this scene, and goes to the next one")}><Check />Ready<KeyHint keys={lit === "ready" ? "enter" : "r"} /></BareButton>
              </>
            )}
            <BareButton type="button" className="cards-side" onPointerDown={keepFocus} onClick={later} {...does("Puts this scene at the back, and goes to the next one")}>Later<KeyHint keys="l" /></BareButton>
          </footer>
        </>
      ) : (
        <Rest projectId={projectId} player={player} stack={stack} since={(id) => comingOf(store, id)?.since} wishOf={(id) => comingOf(store, id)?.wish} isWatching={isWatching} />
      )}
      {gone.map((each) => <Leaving key={each.key} gone={each} onEnd={() => setGone((all) => all.filter((one) => one !== each))} />)}
    </div>
  );
}
