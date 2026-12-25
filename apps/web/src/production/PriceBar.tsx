import { useEffect, useState } from "react";
import { priceAt } from "../protocol";
import { unitOf } from "../protocol/providers";
import { NextRoom } from "../shell/NextRoom";
import { inCorner } from "../splicey/ground";
import { useSelect, useStore } from "../store";
import { Button, IconButton } from "../ui";
import { X } from "../ui/icons";
import { pressingNow } from "../ui/pressing";
import { type Booking, countOf, leftIn, useBooking } from "./booking";
import { secondsOf } from "./recipe";
import { shotsInOrder, takeInFilm } from "./read";
import { needsTake, standingOf, stoppers, whyStopped } from "./standing";
import { goingOn, readyCut } from "./shoot/outcome";
import { Trouble } from "./Trouble";
import { useQuote } from "./use-quote";
import { watchCut } from "./watch";
import { does } from "../ui/is";

/** What the chosen shots cost and what that buys. With nothing chosen it offers the shots that still need a take. */
export function PriceBar({ booking, projectId }: { booking: Booking; projectId: string }) {
  const store = useStore();
  const { chosen, lines, busy } = useBooking(booking);
  const { price, refused, unclear, isAsking } = useQuote(booking);
  const open = useSelect((each) => shotsInOrder(each, projectId).filter((shot) => needsTake(each, shot)).map(({ id }) => id));
  const isShot = useSelect((each) => shotsInOrder(each, projectId).every((shot) => takeInFilm(each, shot)));
  const stopped = useSelect((each) => stoppers(each)[0]);
  const asked = useSelect((each) => each.list("approval", projectId).find(({ data }) => data.status === "requested"));
  const going = useSelect((each) => goingOn(each, projectId));
  const cutId = useSelect((each) => readyCut(each, projectId));
  const isSlow = useIsSlow(isAsking);
  const seconds = useSelect((each) => Math.round([...chosen].reduce((sum, id) => sum + (shotLength(each, id) ?? 0), 0)));
  const covered = useSelect((each) => price && booking.approvals([...chosen], lines, price.provider).find((approval) => leftIn(each, approval) >= price.total));

  if (stopped) return <Bar><Trouble tone="attention" words={whyStopped(stopped)} action="Let it go on" spends="Lets paid work go on" onAct={() => void resume(store, stopped.data.paid?.provider ?? "")} /></Bar>;
  if (chosen.size + lines.size > 0) {
    return (
      <Bar>
        <p>
          <strong>{countOf(chosen.size, lines.size)}</strong>
          <span>{unclear ?? refused ?? (isSlow ? "The Mac that asks for prices isn’t answering. It may be asleep." : [chosen.size > 0 && `${seconds} s of film`, covered && "you already approved this"].filter(Boolean).join(", ") || "In a real voice")}</span>
        </p>
        <span className="price data" data-asking={isAsking ? "" : undefined} role="status">
          {price ? priceAt(price.provider, price.total) : isAsking ? "Pricing" : ""}
        </span>
        {unclear ? null : refused ? (
          <Button onClick={() => { booking.choose([...chosen], lines); void booking.price(); }}>Try again</Button>
        ) : (
          <Button look="primary" disabled={busy} onClick={() => void booking.shoot([...chosen], lines)} {...does(`Sends ${countOf(chosen.size, lines.size)} to be made for that price. ALM asks once more, unless the director approved it before`, { cost: price?.total ?? "unknown", unit: price && unitOf(price.provider) })}>{chosen.size > 0 ? "Shoot" : "Record"}</Button>
        )}
        <IconButton label="Choose none" keys="escape" icon={<X />} onClick={() => booking.choose([])} />
      </Bar>
    );
  }
  if (asked) {
    return (
      <Bar>
        <p>
          <strong>The crew wants {countOf(asked.data.shotIds.length, asked.data.beatIds?.length ?? 0)}</strong>
          <span>{asked.data.reason}</span>
        </p>
        <Button look="primary" onClick={() => booking.open({ approvalId: asked.id })}>See the request</Button>
      </Bar>
    );
  }
  if (going) {
    return (
      <Bar>
        <p>
          <strong>{going}</strong>
          <span>ALM goes on by itself, also when you close this.</span>
        </p>
      </Bar>
    );
  }
  if (cutId) {
    return (
      <Bar>
        <p>
          <strong>Your first cut is ready</strong>
        </p>
        <Button look="primary" onClick={() => watchCut(store, projectId, cutId)}>Watch it</Button>
      </Bar>
    );
  }
  if (open.length > 0) {
    return (
      <Bar>
        <p>
          <strong>{count(open.length, "shot")} without a take</strong>
          <Progress projectId={projectId} />
        </p>
        <Button look="primary" disabled={busy} onClick={() => void booking.shoot(open)} {...does(`Sends ${count(open.length, "shot")} to be made into clips. It costs money`, { cost: "unknown" })}>{open.length === 1 ? "Shoot it" : `Shoot all ${open.length}`}</Button>
      </Bar>
    );
  }
  if (!isShot) return null;
  return (
    <Bar>
      <p>
        <strong>Every shot has a take</strong>
      </p>
      <NextRoom look="primary" />
    </Bar>
  );
}

const Bar = ({ children }: { children: React.ReactNode }) => <div className="price-bar" ref={inCorner}>{children}</div>;

/** "2 on their way" */
function Progress({ projectId }: { projectId: string }) {
  const running = useSelect((store) => shotsInOrder(store, projectId).filter((shot) => standingOf(store, shot).type === "running").length);
  return running > 0 ? <span>{running} more on {running === 1 ? "its" : "their"} way</span> : null;
}

const SLOW_MS = 15_000;

export function useIsSlow(isAsking: boolean): boolean {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!isAsking) return undefined;
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [isAsking]);
  return isSlow;
}

export const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

function shotLength(store: ReturnType<typeof useStore>, id: string): number | undefined {
  const shot = store.get("shot", id);
  return shot && secondsOf(store, shot);
}

export async function resume(store: ReturnType<typeof useStore>, provider: string): Promise<void> {
  // Nobody can say what it lets go on costs, so only the director does it.
  if (pressingNow()) return;
  try {
    store.take(await store.api.resumeProvider(provider));
  } catch {
    store.say("That didn’t reach the studio. Try again in a moment.");
  }
}
