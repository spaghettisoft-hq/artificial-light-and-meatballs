import { useEffect, useRef, useState } from "react";
import { type FilmPlayer, useDeck, usePlayerState } from "../player";
import { ratioOf, scenePicture } from "../projects/film-facts";
import { RoomLink } from "../shell/NextRoom";
import { moveTo } from "../shell/router";
import { useEntity, useSelect, useStore } from "../store";
import { bookingFor } from "../production/booking";
import { usePlan } from "../production/shoot/use-plan";
import { cardWords, firstLine } from "../story/read";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, Play } from "../ui/icons";
import { Ink } from "./Ink";
import { secondsOf } from "./SceneCard";
import { type Card, waitWords } from "./stack";
import type { Wish } from "./note";

type RestProps = {
  projectId: string;
  player: FilmPlayer;
  stack: readonly Card[];
  since: (sceneId: string) => number | undefined;
  wishOf: (sceneId: string) => Wish | undefined;
  /** He asked for the film, and there may be scenes that wait for him. */
  isWatching: boolean;
};

/** No card waits for him. He sees what is on its way, and can watch the film as it is by now. */
export function Rest({ projectId, player, stack, since, wishOf, isWatching }: RestProps) {
  const making = stack.filter(({ state, waitsFor }) => waitsFor.length === 0 && (state === "making" || state === "moment"));
  const waits = waitWords(stack);
  const isDone = stack.every(({ state }) => state === "ready");
  const isTalk = useEntity("project", projectId)?.data.type === "presentation";
  if (isDone && !isWatching) {
    return (
      <main className="cards-rest">
        <h2>{stack.length === 1 ? "The scene is ready" : `All ${stack.length} scenes are ready`}</h2>
        <ul className="cards-all">{stack.map(({ id }) => <Picture key={id} id={id}><Check /></Picture>)}</ul>
        {!isTalk && <PlanAhead projectId={projectId} />}
        <RoomLink room={isTalk ? "rehearse" : "production"} look="primary">{isTalk ? "Next: Rehearse" : "Next: Production"}</RoomLink>
      </main>
    );
  }
  return (
    <main className="cards-rest">
      {!isWatching && waits && making.length === 0 && <h2>{waits.replace(/^(\d+) /, (_, n) => `${n} ${n === "1" ? "scene" : "scenes"} `)}</h2>}
      {!isWatching && waits && <Button look={making.length === 0 ? "primary" : "quiet"} onClick={() => moveTo({ view: "casting", card: undefined })}>Meet them</Button>}
      {!isWatching && making.length > 0 && <h2>{making.length === 1 ? "One scene is still being made" : `${making.length} scenes are still being made`}</h2>}
      {!isWatching && making.length > 0 && <p>{making.length === 1 ? "It opens here by itself when it’s ready." : "Each opens here by itself when it’s ready."}</p>}
      <Film projectId={projectId} player={player} />
      {!isWatching && making.map(({ id }) => <Coming key={id} id={id} number={stack.findIndex((each) => each.id === id) + 1} since={since(id)} wish={wishOf(id)} />)}
    </main>
  );
}

/** Production opens with a plan and its price. Both take a moment, so they are asked for while he still sees this. */
function PlanAhead({ projectId }: { projectId: string }) {
  const store = useStore();
  usePlan(bookingFor(store, projectId), projectId);
  return null;
}

function Film({ projectId, player }: { projectId: string; player: FilmPlayer }) {
  const host = useRef<HTMLDivElement>(null);
  const { film, status } = usePlayerState(player);
  const project = useEntity("project", projectId);
  const isPlaying = status === "playing";
  useDeck(player, host);
  useEffect(() => {
    if (player.getState().status !== "playing") player.seek(0);
  }, [player]);
  return (
    <BareButton type="button" className="cards-film" style={{ "--ratio": project ? ratioOf(project.data) : 16 / 9 }} aria-label={isPlaying ? "Pause the film" : "Play the film so far"} onPointerDown={(event) => event.preventDefault()} onClick={() => player.toggle()}>
      <div ref={host} />
      {!isPlaying && <span><Play />The film so far <time>{secondsOf(film?.frames ?? 0, film?.fps ?? 24)}</time></span>}
    </BareButton>
  );
}

function Picture({ id, children }: { id: string; children?: React.ReactNode }) {
  const picture = useSelect((store) => scenePicture(store, id));
  const title = useEntity("scene", id)?.data.title;
  const words = useSelect((store) => {
    const scene = store.get("scene", id);
    return scene && (cardWords(store, scene) ?? (firstLine(store, scene) || scene.data.title));
  });
  return <li>{picture ? <img src={picture} alt={title} /> : <span>{words}</span>}{children}</li>;
}

/** One that is on its way: its picture so far with his marks, what he asked for, and for how long. */
function Coming({ id, number, since, wish }: { id: string; number: number; since: number | undefined; wish: Wish | undefined }) {
  const title = useEntity("scene", id)?.data.title;
  const picture = useSelect((store) => scenePicture(store, id));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = since === undefined ? undefined : Math.max(0, Math.round((now - since) / 1000));
  return (
    <div className="cards-coming">
      <span>{picture && <img src={picture} alt="" />}{wish && picture && <Ink marks={wish.marks} ratio={16 / 9} />}</span>
      <div>
        <h3>{number} {title}</h3>
        {wish?.sentences.map(({ text, marks }) => <p key={text} data-mark={marks.length > 0 ? "" : undefined}><b>{marks.join(" ")}</b>{text}</p>)}
      </div>
      {seconds !== undefined && <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</time>}
    </div>
  );
}
