import { type Ref, type RefObject, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { CameraLine } from "../board/CameraLine";
import { Frame } from "../board/Frame";
import { WaitsFor } from "../casting/WaitsFor";
import { useTalk } from "../memo";
import { type FilmPlayer, useDeck, useFrame, usePlayerState } from "../player";
import { showDrawing } from "../production/shots";
import { drawingNews, drawingTrouble } from "../production/stills";
import { drawingOf, wishIn } from "../production/drawing";
import { pictureOf, ratioOf } from "../projects/film-facts";
import { useEntity, useSelect, useStore } from "../store";
import { beatsOf, cardWords, isLocked, type Scene, shotsOf, timesOf } from "../story/read";
import { BareButton } from "../ui/Button";
import { Pause, Play } from "../ui/icons";
import { CardScript } from "./CardScript";
import { boxOf, type Cards } from "./cards";
import { Ink } from "./Ink";
import { draw, hear, useCardNote } from "./keep";
import { usePictures } from "./pictures";
import { Speech, type SpeechField } from "./Speech";
import { askedFor, revisionsOf } from "./stack";
import { useCards } from "./use-cards";
import { hasOldVoice } from "./voices";
import type { Swipe } from "./swipe";
import { NextScene, Ways } from "./OtherWays";
import { otherWays } from "./ways";
import { is } from "../ui/is";

export type CardActions = { play: () => void; write: () => void; other: () => void };
type SceneCardProps = {
  scene: Scene;
  number: number;
  cards: Cards;
  player: FilmPlayer;
  /** The picture on this card is on its way. He can look at the old one, and what he says waits for the new one. */
  isMaking: boolean;
  /** He holds the key that shows the picture before. */
  isBefore: boolean;
  swipe: Swipe | undefined;
  onDone: () => void;
  /** A scene that could come after this one is in the film now. */
  onAdd: (sceneId: string) => void;
  box: RefObject<HTMLElement | null>;
  ref: Ref<CardActions>;
};

const SWIPED = { up: "Ready", side: "Later", down: "Back" } as const;

/** One scene with everything he needs to decide about it: the picture, the words, the voices, and what he said so far. */
export function SceneCard({ scene, number, cards, player, isMaking, isBefore, swipe, onDone, onAdd, box, ref }: SceneCardProps) {
  const store = useStore();
  const { id, projectId } = scene;
  const project = useEntity("project", projectId);
  const beats = useSelect((each) => beatsOf(each, scene));
  const note = useCardNote(id);
  const asked = useCards(() => askedFor(store, scene));
  const { all, now } = useSelect((each) => revisionsOf(each, scene), (a, b) => a.now === b.now && a.all.length === b.all.length && a.all.every((take, index) => take === b.all[index]));
  const trouble = useSelect((each) => drawingTrouble(each, scene));
  const isTitle = useSelect((each) => cardWords(each, scene) !== undefined);
  const hasShot = useSelect((each) => shotsOf(each, scene).length > 0);
  const takeId = useSelect((each) => drawingOf(each, scene)?.take.id);
  const times = timesOf(store, projectId ?? "");
  const span = times.scenes.get(id);
  const ratio = project ? ratioOf(project.data) : 16 / 9;
  const talk = useTalk({ box: boxOf(id), isMain: true, group: `cards:${projectId}`, onHeard: (words) => hear(id, words) });
  const speech = useRef<SpeechField>(null);
  const pictures = usePictures(store, id, box);
  const { isOn, isPlaying, play } = usePlay(cards, player, id, span, talk.talking.phase !== "off");
  const others = otherWays(scene);
  const isDrawing = useSelect((each) => drawingNews(each, scene)?.type === "drawing");
  /** How it was before another way came up, to mark what is new. */
  const [came, setCame] = useState<{ id: string; was: Record<string, string> }>();
  const isCame = came !== undefined && came.id === scene.data.way?.id;
  const take = (wayId = others[0]?.id) => {
    const was = wayId ? cards.takeWay(id, wayId) : undefined;
    if (wayId && was) setCame({ id: wayId, was });
  };
  useImperativeHandle(ref, () => ({ play, write: () => speech.current?.focus(), other: () => take() }));

  /** The revision he looks at while he holds its small picture, or the key. */
  const [held, setHeld] = useState<number>();
  const at = held ?? (isBefore && now > 0 ? now - 1 : undefined);
  const before = at === undefined || at === now ? undefined : all[at];
  const next = at === undefined ? undefined : all[at + 1];
  const marks = before ? ((next && wishIn(next)?.marks) ?? []) : note.takeId === takeId ? note.marks : [];
  const canDraw = !isTitle && !isMaking && !before;
  return (
    <article className="scene-card" {...is("scene", id)} ref={box} data-card-now={id} aria-label={`Scene ${number}${scene.data.title ? `, ${scene.data.title}` : ""}`} {...pictures}>
      <header>
        <h2><span>{number}</span>{scene.data.title || "Untitled"}</h2>
        {others.length > 0 && <Ways ways={others} now={isCame ? scene.data.way?.by : undefined} isWaiting={isDrawing} onTake={take} />}
        {now > 0 && <small>Revision {(before && at !== undefined ? at : now) + 1}</small>}
        {isLocked(scene) && <small data-ready="">Ready</small>}
      </header>
      <div className="card-picture" {...is("drawing", id)}>
        {before ? <img src={pictureOf(store, before.data.assetId) ?? ""} alt="" draggable={false} /> : <Frame scene={scene} number={number} />}
        <Deck player={player} isShown={isOn && !before} />
        {!isOn && <Ink marks={marks} ratio={ratio} onDraw={canDraw ? (mark) => draw(id, mark, takeId) : undefined} />}
        {before && <span className="card-tag">Revision {(at ?? 0) + 1}, while you hold it</span>}
        {span && !before && (
          <span className="card-play">
            <BareButton type="button" aria-label={isPlaying ? "Pause" : "Play the scene"} onPointerDown={(event) => event.preventDefault()} onClick={play}>{isPlaying ? <Pause /> : <Play />}</BareButton>
            {isOn ? <Elapsed player={player} at={span.at} fps={player.getState().film?.fps ?? 24} /> : <time>{secondsOf(span.frames, project?.data.fps ?? 24)}</time>}
          </span>
        )}
        <WaitsFor scene={scene} />
        {swipe && <strong className="card-swipe" data-way={swipe.way} style={{ opacity: swipe.far }} data-sure={swipe.far === 1 ? "" : undefined}>{SWIPED[swipe.way]}</strong>}
      </div>
      <Speech key={id} ref={speech} onChangeThere={(answer) => cards.changeThere(id, answer)} sceneId={id} note={note} talk={talk} asked={now > 0 ? asked : undefined} trouble={trouble && `It couldn’t be drawn. ${trouble}`} onDone={onDone} />
      <div className="scene-words">
        <CardScript scene={scene} beats={beats} was={note.was ?? (isCame ? came.was : undefined) ?? (now > 0 ? asked?.was : undefined) ?? {}} isMade={note.was === undefined} spans={times.beats} player={isOn ? player : undefined} />
        <NextScene scene={scene} onAdd={onAdd} />
        <footer>
          {hasShot && !isTitle && <CameraLine scene={scene} onChosen={(camera, changeIds) => cards.chooseCamera(id, camera, changeIds)} />}
          {all.length > 1 && (
            <div className="card-revisions">
              <h3>Revisions</h3>
              <ol>
                {all.map((take, index) => (
                  <li key={take.id}>
                    <Revision number={index + 1} isNow={index === now} isLocked={isLocked(scene)} picture={pictureOf(store, take.data.assetId) ?? ""} onHold={(isHeld) => setHeld(isHeld ? index : undefined)} onPick={() => {
                      const shot = store.get("shot", take.data.shotId);
                      if (shot && index !== now) showDrawing(store, shot, take);
                    }} />
                  </li>
                ))}
              </ol>
            </div>
          )}
        </footer>
      </div>
    </article>
  );
}

const HOLD_MS = 220;

/** A press puts this one up. While he holds it he only looks at it, with the marks he made on it. */
function Revision({ number, isNow, isLocked: locked, picture, onHold, onPick }: { number: number; isNow: boolean; isLocked: boolean; picture: string; onHold: (isHeld: boolean) => void; onPick: () => void }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wasHeld = useRef(false);
  const letGo = () => {
    clearTimeout(timer.current);
    if (wasHeld.current) onHold(false);
  };
  return (
    <BareButton
      type="button"
      aria-pressed={isNow}
      aria-label={`Revision ${number}`}
      onPointerDown={(event) => {
        event.preventDefault();
        wasHeld.current = false;
        timer.current = setTimeout(() => {
          wasHeld.current = true;
          onHold(true);
        }, HOLD_MS);
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onPointerLeave={letGo}
      onContextMenu={(event) => event.preventDefault()}
      onClick={() => !wasHeld.current && !locked && onPick()}
    >
      <img src={picture} alt="" draggable={false} />
      {number}{isNow ? " now" : ""}
    </BareButton>
  );
}

function Deck({ player, isShown }: { player: FilmPlayer; isShown: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useDeck(player, host);
  return <div ref={host} className="card-film" hidden={!isShown} />;
}

function Elapsed({ player, at, fps }: { player: FilmPlayer; at: number; fps: number }) {
  return <time>{secondsOf(Math.max(0, useFrame(player) - at), fps)}</time>;
}

/** "0:05", which is all he needs to know here. */
export const secondsOf = (frames: number, fps: number): string => `${Math.floor(frames / fps / 60)}:${String(Math.floor(frames / fps) % 60).padStart(2, "0")}`;

/** Plays this scene and stops at its end. A line that sounds new is played once by itself, as soon as its voice is there. */
function usePlay(cards: Cards, player: FilmPlayer, sceneId: string, span: { at: number; frames: number } | undefined, isListening: boolean) {
  const { status } = usePlayerState(player);
  const [isOn, setOn] = useState(false);
  const isPlaying = isOn && status === "playing";
  const start = (at: number, frames: number) => {
    player.loop({ at, frames });
    player.setLooping(false);
    player.seek(at);
    player.play();
    setOn(true);
  };
  const play = () => {
    if (isPlaying) return player.pause();
    if (!span) return;
    const { frame } = player;
    // Stopped in the middle, it goes on from there.
    if (isOn && status === "paused" && frame > span.at && frame < span.at + span.frames - 1) return player.play();
    start(span.at, span.frames);
  };
  useEffect(() => {
    if (status === "ended") setOn(false);
  }, [status]);
  useEffect(() => () => {
    player.pause();
    player.clearRange();
  }, [player, sceneId]);

  // Its voice is made a moment after its words.
  const heard = useSelect((each) => {
    const { toHear } = cards;
    if (toHear?.sceneId !== sceneId) return undefined;
    const { beats, voices } = timesOf(each, cards.projectId);
    const isNew = (id: string) => {
      const beat = each.get("beat", id);
      return beat !== undefined && voices.has(id) && !hasOldVoice(each, beat);
    };
    const all = toHear.beatIds.flatMap((id) => (isNew(id) ? [beats.get(id)] : []));
    return all.length === toHear.beatIds.length ? all[0] : undefined;
  });
  const latest = useRef(start);
  useLayoutEffect(() => {
    latest.current = start;
  });
  useEffect(() => {
    if (!heard) return;
    cards.toHear = undefined;
    // While the film plays he hears it anyway. And a microphone that is on would take the line for his.
    if (!isListening && player.getState().status !== "playing") latest.current(heard.at, heard.frames);
  }, [heard, cards, player, isListening]);
  return { isOn, isPlaying, play };
}
