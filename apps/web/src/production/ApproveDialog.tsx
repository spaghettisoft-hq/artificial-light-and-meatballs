import "./approve.css";
import { useState } from "react";
import { priceAt } from "../protocol";
import { same, useSelect, useStore } from "../store";
import { addToCast } from "../cast/casting";
import { go, pageHref } from "../shell/router";
import { Button, Dialog } from "../ui";
import { BareButton } from "../ui/Button";
import { type Booking, countOf, useBooking } from "./booking";
import { unitOf } from "../protocol/providers";
import { LockedPrompts } from "./LockedPrompts";
import { type Locked, lockedFor, lockedIn } from "./locked";
import { faceless } from "./stills";
import { providerName } from "./standing";
import { useQuote } from "./use-quote";

/** What the money is for, when it isn't a shot in a film. */
export type Purpose = { title: string; basis: string; reason: string };
type Choices = {
  /** Whether they may leave room for one more take of each. Without it the cap is the price, to the hundredth. */
  allowSecondTake?: boolean;
  /** Whether a change of the shot gets its new price at once. Without it somebody has to ask, because to ask can send pictures. */
  asksByItself?: boolean;
};
type ApproveDialogProps = Choices & { booking: Booking; hasWatched: () => boolean; onPlay: () => void; purpose?: Purpose };

/**
 * The one place money is spent. It says who gets it, for what, and the most that can go. The words on it are those of
 * the quote itself, so what is read here is what is sent.
 */
export function ApproveDialog({ booking, hasWatched, onPlay, purpose, allowSecondTake = true, asksByItself = true }: ApproveDialogProps) {
  const { asking } = useBooking(booking);
  if (!asking) return null;
  const parts = { booking, watched: hasWatched(), onPlay: () => { booking.close(); onPlay(); } };
  return asking === "price" ? <ForPrice {...parts} purpose={purpose} allowSecondTake={allowSecondTake} asksByItself={asksByItself} /> : <ForRequest {...parts} approvalId={asking.approvalId} />;
}

const titleFor = (shots: number, lines: number): string => `${shots > 0 ? "Shoot" : "Record"} ${countOf(shots, lines)}`;

type Parts = { booking: Booking; watched: boolean; onPlay: () => void };

function ForPrice({ booking, watched, onPlay, purpose, allowSecondTake, asksByItself }: Parts & Required<Choices> & { purpose: Purpose | undefined }) {
  const store = useStore();
  const { quote, stills } = useBooking(booking);
  const { price, refused, unclear, isOld } = useQuote(booking, { asksByItself });
  const locked = useSelect((each) => (isOld ? NOTHING : lockedIn(each, quote?.id)), same);
  const [wantsTwo, setTwice] = useState(false);
  const twice = allowSecondTake && wantsTwo;
  const { chosen, lines } = booking.get();
  const [shots, voices] = quote ? [quote.shotIds.length, quote.lines.size] : [chosen.size, lines.size];
  const cap = (price?.total ?? 0) * (twice ? 2 : 1);
  const provider = price?.provider ?? booking.provider();
  const problem = unclear ?? refused ?? (isOld && !asksByItself ? "This changed after it was priced. Get the price again, and then you can approve it." : undefined);
  const basis = `${purpose?.basis ?? (watched ? "Rough cut watched" : "Rough cut not watched")}, as of change ${store.cursor ?? 0}`;
  return (
    <Dialog open onClose={() => booking.close()} title={purpose?.title ?? titleFor(shots, voices)} confirm={price ? `Approve ${priceAt(provider, cap)}` : "Approve"} cost={price && cap} unit={unitOf(provider)} ready={price !== undefined} onConfirm={() => void booking.approve(cap, basis, purpose?.reason)}>
      {problem ? <p className="approve-refused">{problem}</p> : <Amount amount={price ? cap : undefined} provider={provider} />}
      {stills && <Faceless shotIds={[...chosen]} />}
      <LockedPrompts locked={locked} />
      {allowSecondTake && price && shots > 0 && !stills && (
        <label className="approve-twice">
          <input type="checkbox" checked={twice} onChange={(event) => setTwice(event.target.checked)} />
          Leave room for a second take of each
        </label>
      )}
      <Small watched={watched} onPlay={onPlay} />
    </Dialog>
  );
}

const NOTHING: readonly Locked[] = [];
const MOST_FACES = 3;

/** Who would be drawn with a made-up face, and the way out: their page, whose way back leads here with the price still open. */
function Faceless({ shotIds }: { shotIds: readonly string[] }) {
  const store = useStore();
  const people = JSON.parse(useSelect((each) => JSON.stringify(faceless(each, shotIds.flatMap((id) => each.get("shot", id) ?? []))))) as ReturnType<typeof faceless>;
  if (people.length === 0) return null;
  const names = new Intl.ListFormat("en", { type: "conjunction" }).format(people.map(({ name }) => name));
  return (
    <div className="approve-faces">
      <p>{people.length === 1 ? `There is no picture of ${names} yet, so the face may change from scene to scene.` : `There are no pictures of ${names} yet, so their faces may change from scene to scene.`}</p>
      {people.slice(0, MOST_FACES).map(({ id, name }) => (
        <Button key={id ?? name} look="quiet" onClick={() => (id ? go(pageHref("cast", id)) : addToCast(store, name))}>
          Add a picture of {name}
        </Button>
      ))}
    </div>
  );
}

/** A request that waits, which has its price already: one the crew made, or one from here whose yes never got there. */
function ForRequest({ booking, watched, onPlay, approvalId }: Parts & { approvalId: string }) {
  const approval = useSelect((store) => store.get("approval", approvalId));
  const unclear = useSelect(() => approval && booking.unclear(approval.data.shotIds, approval.data.beatIds ?? []));
  const locked = useSelect((store) => lockedFor(store, approvalId), same);
  const isOutdated = useSelect(() => approval !== undefined && booking.isOutdated(approval));
  const canStart = useSelect(() => approval !== undefined && booking.canStart(approval));
  if (approval?.data.status !== "requested") return null;
  const { capCenticredits, shotIds, beatIds = [], provider, reason } = approval.data;
  return (
    <Dialog
      open
      onClose={() => booking.close()}
      title={titleFor(shotIds.length, beatIds.length)}
      confirm={`Approve ${priceAt(provider, capCenticredits)}`}
      cost={capCenticredits}
      unit={unitOf(provider)}
      ready={canStart}
      onConfirm={() => void booking.decide(approvalId, "approved")}
      decline={{ label: "Say no", onDecline: () => void booking.decide(approvalId, "declined") }}
    >
      {canStart && <Amount amount={capCenticredits} provider={provider} />}
      {isOutdated && <p className="approve-refused">This changed after it was priced, so the price doesn’t count any more. Say no, and then get a new one.</p>}
      {unclear && <p className="approve-refused">{unclear}{canStart && " Everything else in this request starts now."}</p>}
      {reason && <p className="approve-reason">{reason}</p>}
      {!isOutdated && <LockedPrompts locked={locked} />}
      <Small watched={watched} onPlay={onPlay} />
    </Dialog>
  );
}

function Amount({ amount, provider }: { amount: number | undefined; provider: string }) {
  return (
    <p className="approve-amount" data-asking={amount === undefined ? "" : undefined}>
      <strong className="data">{amount === undefined ? "Asking for the price" : priceAt(provider, amount)}</strong>
      <span>to {providerName(provider)}</span>
    </p>
  );
}

function Small({ watched, onPlay }: { watched: boolean; onPlay: () => void }) {
  return (
    <>
      <p>This is the cap. ALM stops as soon as a take costs more than its price. Up to three are in the works at once, so what those cost too much is the most you can lose past it.</p>
      {!watched && (
        <p className="approve-watch">
          You haven’t watched this version of the film.{" "}
          <BareButton type="button" onClick={onPlay}>Play it first</BareButton>
        </p>
      )}
    </>
  );
}
