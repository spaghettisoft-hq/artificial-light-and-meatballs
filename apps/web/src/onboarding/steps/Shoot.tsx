import "../../production/production.css";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApproveDialog, type Purpose } from "../../production/ApproveDialog";
import { type Booking, bookingFor, useBooking } from "../../production/booking";
import { isBought } from "../../production/locked";
import { clipModelAt, filmers } from "../../production/models/models";
import { composePrompt } from "../../production/prompt";
import { PromptField } from "../../production/PromptField";
import { clipSource, filesToSend, modelFor } from "../../production/recipe";
import { suggestShots } from "../../production/shots";
import { filmingOf, hasFootage } from "../../production/standing";
import { UnknownTake } from "../../production/Trouble";
import { useQuote } from "../../production/use-quote";
import { priceAt } from "../../protocol";
import { PROVIDERS, unitOf } from "../../protocol/providers";
import { only } from "../../settings/Providers";
import { same, type Store, useSelect, useStore } from "../../store";
import { firstLine, isLocked, type Scene, scenesOf, type Shot, shotsOf } from "../../story/read";
import { Button } from "../../ui";
import { does } from "../../ui/is";
import { ConnectCard, useConnection } from "../ConnectCard";
import { Next } from "../Next";

type ShootProps = { projectId: string; onNext: () => void };

const PURPOSE: Purpose = { title: "Shoot the final take", basis: "The first steps", reason: "1 shot, from the first steps" };

/**
 * One take, filmed for real. The price is asked for with a press, the yes to it is in ALM's own question, and what
 * was sent once is only ever followed. Everything it shows is in the film, so a reload changes nothing.
 */
export function Shoot({ projectId, onNext }: ShootProps) {
  const store = useStore();
  const booking = useMemo(() => bookingFor(store, projectId), [store, projectId]);
  const { quote } = useBooking(booking);
  const [picked, setPicked] = useState<string>();
  const scenes = useSelect((each) => scenesOf(each, projectId));
  const shot = useSelect((each) => each.get("shot", picked) ?? leadIn(each, projectId, quote?.shotIds[0]));
  useReturn(booking, projectId);
  const pick = (scene: Scene) => {
    if (shotsOf(store, scene).length === 0) suggestShots(store, [scene]);
    setPicked(shotsOf(store, scene)[0]?.id);
  };
  const standing = useSelect((each) => (shot ? filmingOf(each, shot) : undefined), same);
  const isShot = useSelect((each) => shot !== undefined && hasFootage(each, shot));
  const isOut = standing?.type === "unknown" || standing?.type === "running";
  return (
    <>
      <h1>Shoot the final take.</h1>
      {standing?.type === "unknown" ? (
        <>
          <p>Nobody can say yet whether this take was charged, so ALM won’t send it again.</p>
          <UnknownTake key={standing.job.id} job={standing.job} />
        </>
      ) : standing?.type === "running" ? (
        <p role="status">It’s being filmed: {standing.message}. ALM goes on by itself, also when you close this, and the take lands in your film.</p>
      ) : isShot ? (
        <p role="status">Your take is in the film. Every other scene is as it was.</p>
      ) : (
        <>
          <p>A model films one scene for real, and that costs money. You read the exact prompt and the price first, and nothing is spent without your yes.</p>
          {standing?.type === "failed" && <p className="welcome-problem" role="status">{standing.why}</p>}
          {scenes.length > 1 && <Scenes scenes={scenes} chosen={shot?.data.sceneId} onPick={pick} />}
          {shot ? <Order key={shot.id} booking={booking} shot={shot} /> : scenes.length === 1 && <OnlyScene scenes={scenes} onPick={pick} />}
        </>
      )}
      <div className="welcome-ways">
        {isOut || isShot ? (
          <Next onPress={onNext}>Finish setup</Next>
        ) : (
          <Button look="quiet" onClick={onNext}>
            Skip for now
          </Button>
        )}
      </div>
      <p className="welcome-small">Your rough cut is already a film — open it across Script, Rough Cut, Produce, Edit and Publish anytime.</p>
      <ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} purpose={PURPOSE} allowSecondTake={false} asksByItself={false} />
    </>
  );
}

/** The shot this is about when they haven't said: the one something is going on with, then the one with a price, and then the first. */
function leadIn(store: Store, projectId: string, priced: string | undefined): Shot | undefined {
  const shots = scenesOf(store, projectId).flatMap((scene) => shotsOf(store, scene).slice(0, 1));
  const isAt = (type: "unknown" | "running") => shots.find((shot) => filmingOf(store, shot).type === type);
  return isAt("unknown") ?? isAt("running") ?? store.get("shot", priced) ?? shots.find((shot) => hasFootage(store, shot)) ?? shots[0];
}

/**
 * Opens the question again that was open when the page went away: a request that waits for a yes, or else a price.
 * Either has to be for what the shot is now. Once for each visit, so that closing it closes it.
 */
function useReturn(booking: Booking, projectId: string): void {
  const isLive = useSelect(({ status }) => status === "live");
  const requested = useSelect((store) => store.list("approval", projectId).find((one) => one.data.status === "requested" && !booking.isOutdated(one))?.id);
  const kept = useSelect(() => booking.keptPrice()?.id);
  const hasReturned = useRef(false);
  useEffect(() => {
    if (hasReturned.current || !isLive || (!requested && !kept)) return;
    hasReturned.current = true;
    // What this page asked for itself is no return.
    if (booking.get().quote || booking.get().asking) return;
    const price = booking.keptPrice();
    if (requested) booking.open({ approvalId: requested });
    else if (price) booking.resume(price);
  }, [booking, isLive, requested, kept]);
}

function Scenes({ scenes, chosen, onPick }: { scenes: readonly Scene[]; chosen: string | undefined; onPick: (scene: Scene) => void }) {
  const store = useStore();
  const name = useId();
  return (
    <fieldset className="welcome-choice">
      <legend>Which scene</legend>
      {scenes.map((scene, index) => (
        <label key={scene.id}>
          <input type="radio" name={name} checked={scene.id === chosen} disabled={isLocked(scene) && shotsOf(store, scene).length === 0} onChange={() => onPick(scene)} />
          {index + 1}. {firstLine(store, scene) || scene.data.title || "A scene without words"}
        </label>
      ))}
    </fieldset>
  );
}

function OnlyScene({ scenes: [scene], onPick }: { scenes: readonly Scene[]; onPick: (scene: Scene) => void }) {
  if (!scene || isLocked(scene)) return null;
  return (
    <div className="welcome-ways">
      <Button onClick={() => onPick(scene)}>Write its prompt</Button>
    </div>
  );
}

/** Who films it, the words they get, what leaves this computer for a price, and then the price. */
function Order({ booking, shot }: { booking: Booking; shot: Shot }) {
  const store = useStore();
  const name = useId();
  const { provider, isPricedHere = false } = useSelect((each) => modelFor(each, shot).model);
  const info = PROVIDERS.get(provider);
  const connection = useConnection(info);
  const label = info?.label ?? provider;
  const files = useSelect((each) => filesToSend(each, shot), same);
  const isEmpty = useSelect((each) => composePrompt(clipSource(each, shot)) === "");
  const isLive = useSelect(({ status }) => status === "live");
  const { quote } = useBooking(booking);
  const isOurs = quote?.shotIds.length === 1 && quote.shotIds[0] === shot.id;
  // Its request is with the studio, and only the yes didn't get there. That request can be answered, and the price can't be used twice.
  const isAsked = useSelect((each) => quote !== undefined && isBought(each, quote.id));
  const { price, refused, isAsking, isOld } = useQuote(booking, { asksByItself: false });
  // One that was sent off for a yes, and the page went away before the yes got there.
  const request = useSelect((each) => each.list("approval", shot.projectId).find(({ data }) => data.status === "requested" && data.shotIds.includes(shot.id)));
  const isPast = useSelect(() => request !== undefined && booking.isOutdated(request));
  const askPrice = () => {
    booking.replaceRequest(shot.id);
    void booking.showPrice([shot.id]);
  };
  const film = (chosen: string) => store.change("Choose who films it", (tx) => tx.patch("shot", shot.id, { model: clipModelAt(chosen)?.id ?? null }));
  return (
    <>
      <fieldset className="welcome-choice">
        <legend>Who films it</legend>
        {filmers.map((id) => (
          <label key={id}>
            <input type="radio" name={name} value={id} checked={id === provider} onChange={() => film(id)} />
            {PROVIDERS.get(id)?.label}
          </label>
        ))}
      </fieldset>
      {info && <ConnectCard key={provider} info={info} connection={connection} />}
      <div className="welcome-prompt">
        <h2>The prompt</h2>
        <PromptField shot={shot} name="this scene" />
      </div>
      <p className="welcome-sent">{whatLeaves(label, files, isPricedHere)}</p>
      {isOurs && refused && <p className="welcome-problem" role="status">{refused}</p>}
      {((isOurs && isOld) || (!quote && isPast)) && <p role="status">You changed it since it was priced, so it needs a new price.</p>}
      <div className="welcome-ways">
        {isOurs && price && !isAsked ? (
          <Button look="primary" onClick={() => booking.open("price")} {...does("Shows the price, for the director to approve", { cost: price.total, unit: unitOf(price.provider) })}>
            Review {priceAt(price.provider, price.total)}
          </Button>
        ) : request && !isPast && (!isOurs || isAsked) ? (
          <Button look="primary" onClick={() => booking.open({ approvalId: request.id })} {...does("Shows the price, for the director to approve", { cost: request.data.capCenticredits, unit: unitOf(request.data.provider) })}>
            Review {priceAt(request.data.provider, request.data.capCenticredits)}
          </Button>
        ) : (
          <Button look="primary" disabled={!connection.isReady || !isLive || isEmpty || (isOurs && isAsking)} onClick={askPrice} {...only(isPricedHere ? "Works out the price on this computer" : `Sends the prompt and its pictures to ${label} for a price`)}>
            {isOurs && isAsking ? "Asking for the price" : "Get the price"}
          </Button>
        )}
      </div>
    </>
  );
}

/** What a price sends away, and what only a yes to it does. */
function whatLeaves(label: string, files: readonly string[], isPricedHere: boolean): string {
  const [which, copies] = files.length === 1 ? ["this picture", "a small copy"] : [`these ${files.length} pictures`, "small copies"];
  const all = `the prompt above${files.length > 0 ? ` and ${which}, as ${copies}: ${files.join(", ")}` : ""}`;
  return isPricedHere
    ? `“Get the price” works it out on this computer and sends nothing. Only if you approve the price does ${label} get ${all}.`
    : `“Get the price” sends ${label} ${all}. Nothing goes there before that, and nothing is made before you approve the price.`;
}
