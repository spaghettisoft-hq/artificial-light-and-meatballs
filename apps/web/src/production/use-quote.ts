import { useEffect } from "react";
import { useSelect } from "../store";
import { type Booking, type Price, priceIn, useBooking } from "./booking";

/** He may still be choosing, or typing. */
const SETTLE_MS = 700;

type Quoted = { price: Price | undefined; refused: string | undefined; unclear: string | undefined; isAsking: boolean; /** The price that was asked for is for something else than what is chosen now. */ isOld: boolean };

/**
 * The price of what is chosen. It is asked for by itself, and again whenever a prompt or a picture changes. With
 * `asksByItself: false` only somebody's press asks, because to ask can send their pictures.
 */
export function useQuote(booking: Booking, { asksByItself = true }: { asksByItself?: boolean } = {}): Quoted {
  const { chosen, lines, quote, trouble, busy } = useBooking(booking);
  const key = useSelect(() => booking.key());
  const isEmpty = chosen.size + lines.size === 0;
  // The studio gives no price for these. It is asked for once he has settled them.
  const unclear = useSelect(() => booking.unclear(chosen, lines.keys()));
  const job = useSelect((store) => store.get("job", quote?.id));
  const isCurrent = quote !== undefined && quote.key === key;
  useEffect(() => {
    if (!asksByItself || isEmpty || isCurrent || busy || trouble || unclear) return undefined;
    const timer = window.setTimeout(() => void booking.price(), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [booking, asksByItself, isEmpty, key, isCurrent, busy, trouble, unclear]);
  const refused = trouble ?? (isCurrent && job?.data.status === "failed" ? job.data.error : undefined);
  const price = isCurrent && !unclear ? priceIn(job) : undefined;
  return { price, refused, unclear, isAsking: !isEmpty && !price && !refused && !unclear && (asksByItself || isCurrent), isOld: quote !== undefined && !isCurrent };
}
