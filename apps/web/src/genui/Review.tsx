import { createContext, type ReactNode, use, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ApproveDialog, type Purpose } from "../production/ApproveDialog";
import { Booking, countOf, useBooking } from "../production/booking";
import { here, hrefOf, onPlace } from "../shell/router";
import { useStore } from "../store";
import { type Quoted, quotedIn, review } from "./quote";

const ReviewContext = createContext<((quoteId: string) => void) | null>(null);

/** Asks the director about a price in ALM's own dialog. There is none where nothing could show it. */
export const useReview = (): ((quoteId: string) => void) | null => use(ReviewContext);

type Open = { booking: Booking; purpose: Purpose };

/**
 * Holds the question about money for every card. It is outside of Splicey, who moves into whatever dialog is open and
 * would take his own along. The booking is its own too, so what the director has chosen in Production stays chosen.
 */
export function ReviewProvider({ onAsk, children }: { /** The question comes up. */ onAsk?: () => void; children: ReactNode }) {
  const store = useStore();
  const [open, setOpen] = useState<Open>();
  const ask = useCallback((quoteId: string) => {
    const quoted = quotedIn(store, quoteId);
    if (!quoted) return;
    const booking = new Booking(store, quoted.projectId);
    review(store, booking, quoteId);
    setOpen({ booking, purpose: purposeOf(quoted) });
    onAsk?.();
  }, [store, onAsk]);
  return (
    <ReviewContext value={ask}>
      {children}
      {open && createPortal(<Question {...open} />, document.body)}
    </ReviewContext>
  );
}

function Question({ booking, purpose }: Open) {
  const store = useStore();
  const { trouble, asking, stills } = useBooking(booking);
  // On another page the question would be in the way. One link in it leads to somebody's own page.
  useEffect(() => {
    const from = pageNow();
    return onPlace(() => pageNow() !== from && booking.close());
  }, [booking]);
  // While the question is open it says so itself, and for drawings the booking does.
  const isSaidThere = asking !== undefined || stills;
  // Only when trouble comes. Closing the question must not say it once more.
  useEffect(() => {
    if (trouble && !isSaidThere) store.say(trouble);
  }, [store, trouble]);
  return <ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} purpose={purpose} />;
}

function pageNow(): string {
  const place = here();
  return hrefOf(place.kind === "project" ? { ...place, at: {} } : place);
}

/** The approval keeps this. The card can't tell whether the rough cut was watched, and says so. */
function purposeOf({ shots, lines, isStills }: Quoted): Purpose {
  const what = isStills ? (shots === 1 ? "1 drawing" : `${shots} drawings`) : countOf(shots, lines);
  return { title: `${isStills ? "Buy" : shots > 0 ? "Shoot" : "Record"} ${what}`, reason: `${what}, from a card of Splicey’s`, basis: "Asked from Splicey’s card, without checking whether the rough cut was watched" };
}
