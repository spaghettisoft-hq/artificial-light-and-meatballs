import "./approve.css";
import { useState } from "react";
import { priceAt } from "../protocol";
import { useSelect, useStore } from "../store";
import { addToCast } from "../cast/casting";
import { go, pageHref } from "../shell/router";
import { Button, Dialog } from "../ui";
import { BareButton } from "../ui/Button";
import { type Booking, countOf, useBooking } from "./booking";
import { unitOf } from "../protocol/providers";
import { PROVIDER } from "./models/models";
import { faceless } from "./stills";
import { providerName } from "./standing";
import { useQuote } from "./use-quote";

/** What the money is for, when it isn't a shot in a film. */
export type Purpose = { title: string; basis: string; reason: string };
type ApproveDialogProps = { booking: Booking; hasWatched: () => boolean; onPlay: () => void; purpose?: Purpose };

/** The one place money is spent. It says who gets it, for what, and the most that can go. */
export function ApproveDialog({ booking, hasWatched, onPlay, purpose }: ApproveDialogProps) {
  const { asking } = useBooking(booking);
  if (!asking) return null;
  const parts = { booking, watched: hasWatched(), onPlay: () => { booking.close(); onPlay(); } };
  return asking === "price" ? <ForPrice {...parts} purpose={purpose} /> : <ForRequest {...parts} approvalId={asking.approvalId} />;
}

const titleFor = (shots: number, lines: number): string => `${shots > 0 ? "Shoot" : "Record"} ${countOf(shots, lines)}`;

type Parts = { booking: Booking; watched: boolean; onPlay: () => void };

function ForPrice({ booking, watched, onPlay, purpose }: Parts & { purpose: Purpose | undefined }) {
  const store = useStore();
  const { quote, stills } = useBooking(booking);
  const { price, refused, unclear } = useQuote(booking);
  const [twice, setTwice] = useState(false);
  const { chosen, lines } = booking.get();
  const [shots, voices] = quote ? [quote.shotIds.length, quote.lines.size] : [chosen.size, lines.size];
  const cap = (price?.total ?? 0) * (twice ? 2 : 1);
  const provider = price?.provider ?? PROVIDER;
  const basis = `${purpose?.basis ?? (watched ? "Rough cut watched" : "Rough cut not watched")}, as of change ${store.cursor ?? 0}`;
  return (
    <Dialog open onClose={() => booking.close()} title={purpose?.title ?? titleFor(shots, voices)} confirm={price ? `Approve ${priceAt(provider, cap)}` : "Approve"} cost={price && cap} unit={unitOf(provider)} ready={price !== undefined} onConfirm={() => void booking.approve(cap, basis, purpose?.reason)}>
      {(unclear ?? refused) ? <p className="approve-refused">{unclear ?? refused}</p> : <Amount amount={price ? cap : undefined} provider={provider} />}
      {stills && <Faceless shotIds={[...chosen]} />}
      {price && shots > 0 && !stills && (
        <label className="approve-twice">
          <input type="checkbox" checked={twice} onChange={(event) => setTwice(event.target.checked)} />
          Leave room for a second take of each
        </label>
      )}
      <Small watched={watched} onPlay={onPlay} />
    </Dialog>
  );
}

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

/** A request the crew made. It has its price already. */
function ForRequest({ booking, watched, onPlay, approvalId }: Parts & { approvalId: string }) {
  const approval = useSelect((store) => store.get("approval", approvalId));
  const unclear = useSelect(() => approval && booking.unclear(approval.data.shotIds, approval.data.beatIds ?? []));
  const canStart = useSelect(() => approval !== undefined && booking.canStart(approval.data));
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
      {unclear && <p className="approve-refused">{unclear}{canStart && " Everything else in this request starts now."}</p>}
      {reason && <p className="approve-reason">{reason}</p>}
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
