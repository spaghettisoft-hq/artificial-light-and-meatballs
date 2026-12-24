import { useEffect, useState } from "react";
import { newId } from "../../protocol";
import { type Store, useSelect, useStore } from "../../store";
import type { Shot } from "../../story/read";
import { type Booking, type Takes, useBooking } from "../booking";
import { useQuote } from "../use-quote";
import { planFor, planMark, takesIn, wholeFilm } from "./plan";

/** The assistant director answers in a few seconds. After this ALM goes by its own rule. */
const PATIENCE_MS = 25_000;
/** Asked for on this page, by film and script. */
const askedOn = new WeakMap<Store, Set<string>>();

export type Planned = { shots: readonly Shot[]; takes: Takes; isThinking: boolean };

/**
 * The plan for a whole film that is Ready, and its price, both asked for by themselves. Nothing for any other film.
 * It is what is chosen only while it `isShown`. Elsewhere he chooses shots himself, and gets the whole film back here.
 */
export function usePlan(booking: Booking, projectId: string, isShown = true): Planned & ReturnType<typeof useQuote> {
  const store = useStore();
  const shots = useSelect((each) => wholeFilm(each, projectId));
  const mark = useSelect((each) => (shots.length > 0 ? planMark(each, shots) : ""));
  const plan = useSelect((each) => (mark ? planFor(each, projectId, mark) : undefined));
  const [late, setLate] = useState("");
  const isOver = plan?.data.status === "succeeded" || plan?.data.status === "failed" || late === mark;
  useEffect(() => {
    if (!mark || isOver) return undefined;
    const key = `${projectId}/${mark}`;
    const asked = askedOn.get(store) ?? new Set();
    askedOn.set(store, asked);
    if (!plan && !asked.has(key)) {
      asked.add(key);
      store.api.createJob({ id: newId(), type: "produce", projectId, input: { ask: "plan", mark } }).then((entities) => store.take(entities), () => setLate(mark));
    }
    const timer = window.setTimeout(() => setLate(mark), PATIENCE_MS);
    return () => window.clearTimeout(timer);
  }, [store, projectId, mark, plan, isOver]);

  const text = useSelect((each) => (isOver ? JSON.stringify([...takesIn(each, shots, plan)]) : ""));
  const ids = shots.map(({ id }) => id).join();
  useEffect(() => {
    if (!isShown || !ids) return undefined;
    // What he looked at before isn't the whole film, and this screen may never sell it as that.
    if (!text) return booking.choose([]);
    booking.plan(ids.split(","), new Map(JSON.parse(text) as [string, number][]));
    // A page that was closed can still have the film as it was before he pressed. What he chose himself stays.
    return () => {
      if (booking.get().isPlan) booking.choose([]);
    };
  }, [booking, isShown, ids, text]);
  const { takes, isPlan } = useBooking(booking);
  const quote = useQuote(booking);
  return { shots, takes, isThinking: mark !== "" && !isOver, ...(isPlan ? quote : { ...quote, price: undefined, isAsking: mark !== "" }) };
}
