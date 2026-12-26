import "./production.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Slate } from "../art";
import { useCommands } from "../shell/commands";
import { RoomLink } from "../shell/NextRoom";
import { moveTo, useSpot } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { useSelect, useStore } from "../store";
import type { Shot } from "../story/read";
import { Button, EmptyState } from "../ui";
import { type FilmPlayer, usePlayerState, useProjectFilm } from "../player";
import { ApproveDialog } from "./ApproveDialog";
import { bookingFor, requestAt, useBooking } from "./booking";
import { Director } from "./Director";
import { isForDrawing } from "./drawing";
import { count, PriceBar } from "./PriceBar";
import { CardVoices } from "./VoiceLines";
import { emptyScenes, shotName, shotsInOrder, takeInFilm, takesOf, watchable } from "./read";
import { Opening } from "./shoot/Opening";
import { goingOn } from "./shoot/outcome";
import { OddOnes } from "./shoot/OddOnes";
import { usePlan } from "./shoot/use-plan";
import { type RowActions, ShotRow } from "./ShotRow";
import { pickTake, rejectTake, suggestShots } from "./shots";
import { useChoices } from "./TakeGrid";
import { useStageParts } from "./use-stage-parts";

const GROUP = "Takes";

/** Where a storyboard becomes footage: the film on the stage, and every shot it needs beside it. */
export default function ProductionRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const film = useProjectFilm(projectId);
  const { player } = film;
  const booking = useMemo(() => bookingFor(store, projectId), [store, projectId]);
  const { chosen, stills } = useBooking(booking);
  // A price for the storyboard that he left open belongs there. Nothing here may go on with it.
  useEffect(() => {
    if (stills) booking.close();
  }, [booking, stills]);
  const shots = useSelect((each) => shotsInOrder(each, projectId));
  const bare = useSelect((each) => emptyScenes(each, projectId));
  const isHere = useSelect((each) => each.hasProject(projectId));
  const view = useSpot((at) => at.open);
  const shotId = useSpot((at) => at.shot);
  const beatId = useSpot((at) => at.beat);
  const shot = shots.find(({ id }) => id === shotId);
  const list = useRef<HTMLDivElement>(null);
  const scroll = useKeptScroll(`${projectId}/production`);

  const choices = useChoices(shot);
  const [heldId, setHeldId] = useState<string>();
  // The row shows every take, so he can point at one that is too old for the grid.
  const takes = useSelect((each) => (shot ? watchable(takesOf(each, shot)) : []));
  const inFilmId = useSelect((each) => (shot ? takeInFilm(each, shot)?.id : undefined));
  const held = takes.find(({ id }) => id === heldId) ?? takes.find(({ id }) => id === inFilmId) ?? choices.at(-1);
  // Several takes and no pick is a question, so opening the shot asks it.
  // ALM compares them first. Then the better one is in the film and nothing has to be asked.
  const isBeingShot = useSelect((each) => goingOn(each, projectId) !== undefined);
  const clips = choices.filter(({ data }) => !isForDrawing(data));
  const isAsking = view === undefined && clips.length > 1 && !isBeingShot && !clips.some(({ id, data }) => data.critic || id === shot?.data.pickedTakeId);
  const show = shot && choices.length > 0 ? (view === "versus" ? "versus" : (view === "takes" || isAsking) && choices.length > 1 ? "takes" : undefined) : undefined;

  const actions = useMemo<RowActions>(
    () => ({
      open: (next) => {
        const isOpen = new URLSearchParams(location.search).get("shot") === next.id;
        // Closing one leaves him with the shots, and not with the plan for all of them.
        moveTo({ shot: isOpen ? undefined : next.id, open: isOpen ? "shots" : undefined, beat: undefined });
        const span = player.getState().film?.shots.find(({ id }) => id === next.id);
        if (!isOpen && span) player.seek(span.at);
      },
      compare: (next) => moveTo({ shot: next.id, open: watchableCount(store, next) > 1 ? "takes" : "versus" }),
      direct: (next) => {
        player.pause();
        moveTo({ shot: next.id, open: "direct" });
      },
      hold: setHeldId,
    }),
    [player, store],
  );

  useStageParts({ film, projectId, shot, choices, held, show, isDirecting: view === "direct", beatId, onHold: setHeldId });

  const reject = () => {
    if (!shot || !held) return;
    // The reason is the useful part. The caret is there before the next key, or its first letter would be lost.
    flushSync(() => rejectTake(store, shot, held));
    list.current?.querySelector<HTMLElement>(`[data-refusal="${CSS.escape(held.id)}"] textarea`)?.focus();
  };
  const close = () => moveTo({ open: view === undefined && isAsking ? "film" : undefined });
  useCommands([
    ...(shot && choices.length > 0
      ? [
          { id: "take-reject", title: `Turn down take ${held?.data.number ?? ""}`, group: GROUP, keys: "x", wins: true, run: reject },
          { id: "take-versus", title: "Before and after this take", group: GROUP, keys: "b", wins: true, run: () => moveTo({ open: show === "versus" ? (choices.length > 1 ? "takes" : undefined) : "versus" }) },
          { id: "take-compare", title: "Compare takes", group: GROUP, keys: "t", wins: true, run: () => actions.compare(shot) },
          ...(show === "takes" ? [] : choices.map((take, index) => ({ id: `use-${index + 1}`, title: `Use take ${take.data.number}`, group: GROUP, keys: String(index + 1), wins: true, run: () => pickTake(store, shot, take) }))),
        ]
      : []),
    ...(shot ? [{ id: "take-another", title: "Another take", group: GROUP, keys: "shift+t", wins: true, spends: true, run: () => void booking.shoot([shot.id]) }] : []),
    ...(shot && view !== "direct" ? [{ id: "direct", title: "Direct the camera", group: GROUP, keys: "d", wins: true, run: () => actions.direct(shot) }] : []),
    ...(show ? [{ id: "takes-close", title: "Back to the film", group: GROUP, keys: "escape", wins: true, run: close }] : []),
  ]);
  useArrivalOf(list, shotId);
  // Home and the Queue link straight to a request the crew made.
  const requestId = requestAt(view);
  useEffect(() => {
    if (!requestId || !isHere) return;
    if (store.get("approval", requestId)?.data.status === "requested") booking.open({ approvalId: requestId });
    moveTo({ open: undefined });
  }, [store, booking, requestId, isHere]);
  const isAsked = useSelect((each) => each.list("approval", projectId).some(({ data }) => data.status === "requested"));
  useShotFromLink(player, shotId);
  // He opens the shots themselves when he wants something else than the plan.
  const isPlanShown = !shot && !isAsked && view !== "shots";
  const plan = usePlan(booking, projectId, isPlanShown);

  if (!isHere) return null;
  if (plan.shots.length > 0 && isPlanShown) return <Opening booking={booking} plan={plan} />;
  const suggest = () => suggestShots(store, bare);
  // The price is over the list of shots, which he sees here for the first time. So it asks even when a budget covers them.
  const shootAll = () => {
    suggest();
    void booking.showPrice(shotsInOrder(store, projectId).map(({ id }) => id));
  };
  const money = (
    <>
      <PriceBar booking={booking} projectId={projectId} />
      {!stills && <ApproveDialog booking={booking} hasWatched={() => film.viewing.isDone()} onPlay={() => { player.seek(0); player.play(); }} />}
    </>
  );
  if (shots.length === 0) {
    const empty = (
      <EmptyState
        art={<Slate size="100%" />}
        line={bare.length > 0 ? "Nobody has told the camera where to stand." : "There is nothing to shoot until something is written."}
        action={
          bare.length > 0 ? (
            <>
              <Button look="primary" onClick={shootAll}>
                Shoot {bare.length === 1 ? "it" : `all ${count(bare.length, "scene")}`}
              </Button>
              <Button look="quiet" onClick={suggest}>
                Only suggest the shots
              </Button>
            </>
          ) : (
            <RoomLink room="script" look="primary">
              Write the first line
            </RoomLink>
          )
        }
      />
    );
    // The crew can ask for voices before there is anything to shoot.
    return isAsked ? <div className="production">{empty}{money}</div> : empty;
  }
  if (view === "direct" && shot) {
    return <Director film={film} shot={shot} name={shotName(store, shot)} beatId={beatId} onBeat={(beat) => moveTo({ beat })} onDone={() => moveTo({ open: undefined, beat: undefined })} />;
  }
  return (
    <div className="production">
      <div className="shot-rows" ref={(element) => { list.current = element; return scroll(element); }}>
        <OddOnes projectId={projectId} />
        {plan.shots.length > 0 && (
          <p className="shots-bare">
            <Button look="quiet" onClick={() => moveTo({ open: undefined, shot: undefined })}>
              Back to the whole film
            </Button>
          </p>
        )}
        {bare.length > 0 && (
          <p className="shots-bare">
            {count(bare.length, "scene")} {bare.length === 1 ? "has" : "have"} no shots.
            <Button look="quiet" onClick={suggest}>
              Suggest them
            </Button>
          </p>
        )}
        <ol>
          {shots.map((each) => (
            <li key={each.id}>
              <ShotRow shot={each} booking={booking} isChosen={chosen.has(each.id)} isOpen={each.id === shotId} actions={actions} />
            </li>
          ))}
        </ol>
        <CardVoices projectId={projectId} booking={booking} />
      </div>
      {money}
    </div>
  );
}

const watchableCount = (store: ReturnType<typeof useStore>, shot: Shot): number =>
  takesOf(store, shot).filter(({ data }) => data.assetId && data.status !== "rejected" && store.get("asset", data.assetId)?.data.media === "video").length;

/** A link to a shot without a frame, such as one from Home, starts the film there. */
function useShotFromLink(player: FilmPlayer, shotId: string | undefined): void {
  const { film } = usePlayerState(player);
  const hasFrame = useSpot((at) => at.f !== undefined);
  const span = film?.shots.find(({ id }) => id === shotId);
  const start = span?.at;
  useEffect(() => {
    if (start !== undefined && !hasFrame) player.seek(start);
  }, [player, start, hasFrame]);
}

/** Brings the shot in the address into view, such as after a link from Home. */
function useArrivalOf(list: React.RefObject<HTMLElement | null>, shotId: string | undefined): void {
  useEffect(() => {
    if (!shotId) return undefined;
    const frame = requestAnimationFrame(() => list.current?.querySelector(`[data-shot="${CSS.escape(shotId)}"]`)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [list, shotId]);
}
