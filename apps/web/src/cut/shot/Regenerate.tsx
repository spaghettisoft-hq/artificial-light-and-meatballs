import "../../production/production.css";
import { useEffect, useMemo, useState } from "react";
import { ApproveDialog, type Purpose } from "../../production/ApproveDialog";
import { type Booking, bookingFor, useBooking } from "../../production/booking";
import { filmingOf, type Standing } from "../../production/standing";
import { Gossip, Threading } from "../../production/Threading";
import { Trouble, UnknownTake } from "../../production/Trouble";
import { projectHref, go } from "../../shell/router";
import { useSelect, useStore } from "../../store";
import type { Shot } from "../../story/read";
import { Button } from "../../ui";
import { RefreshCw } from "../../ui/icons";
import { does } from "../../ui/is";
import type { Desk } from "../desk";

const PURPOSE: Purpose = { title: "Regenerate clip", basis: "From Edit", reason: "Regenerate clip from Edit" };

/**
 * The question about the money. It is beside the shot and not in it, because the film may play on to another shot
 * while the price is on its way. It is ever only about one new take.
 */
export function RegenerateQuestion({ desk, projectId }: { desk: Desk; projectId: string }) {
  const booking = useProjectBooking(projectId);
  const { asking, stills } = useBooking(booking);
  const [isOurs, setOurs] = useState(false);
  // One that was left open in another room is about something else, and belongs there.
  useEffect(() => {
    const closeAny = () => {
      if (booking.get().asking) booking.close();
    };
    closeAny();
    setOurs(true);
    return closeAny;
  }, [booking]);
  if (!isOurs || stills || asking !== "price") return null;
  return <ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => desk.player.play()} purpose={PURPOSE} allowSecondTake={false} />;
}

function useProjectBooking(projectId: string): Booking {
  const store = useStore();
  return useMemo(() => bookingFor(store, projectId), [store, projectId]);
}

/** How the filming of a shot stands, and what asks for it once more. It asks even when a budget covers it, and buys nothing by itself. */
export function useRegenerate(projectId: string, shot: Shot | undefined): { standing: Standing; canAsk: boolean; ask: () => void } {
  const booking = useProjectBooking(projectId);
  const { busy } = useBooking(booking);
  const standing = JSON.parse(useSelect((store) => JSON.stringify(shot ? filmingOf(store, shot) : IDLE))) as Standing;
  // One that may have been charged is never bought again before the director has settled it.
  const canAsk = shot !== undefined && !busy && (standing.type === "idle" || standing.type === "failed");
  return { standing, canAsk, ask: () => void (shot && canAsk && booking.showPrice([shot.id])) };
}

const IDLE: Standing = { type: "idle" };

export function RegenerateButton({ ask, isDisabled }: { ask: () => void; isDisabled: boolean }) {
  return (
    <Button look="quiet" icon={<RefreshCw />} keys="shift+t" aria-haspopup="dialog" disabled={isDisabled} onClick={ask} {...does("Shows what one new take of this shot costs, and what is sent for it. Nothing is made before the director says yes", { cost: "unknown" })}>
      Regenerate clip
    </Button>
  );
}

/** What became of the last try. A finished one is among the takes, and nothing more is said about it. */
export function RegenerateNews({ projectId, shot, standing }: { projectId: string; shot: Shot; standing: Standing }) {
  const { trouble, asking, chosen } = useBooking(useProjectBooking(projectId));
  if (standing.type === "unknown") return <UnknownTake key={standing.job.id} job={standing.job} />;
  if (standing.type === "running") {
    return (
      <div className="clip-news" role="status">
        <Threading running={standing} size={64} />
        <p>
          <strong>{standing.message}</strong>
          <span>{standing.isQueued ? "The new take will be here with the others. You can go on cutting." : <Gossip id={standing.take.id} />}</span>
        </p>
      </div>
    );
  }
  // While the question is open it says so itself.
  if (trouble && !asking && chosen.has(shot.id)) return <Trouble words={trouble} />;
  if (standing.type !== "failed") return null;
  const isAboutWords = /change the prompt/i.test(standing.why);
  return <Trouble words={standing.why} {...(isAboutWords && { action: "Change the prompt", onAct: () => go(projectHref(projectId, { shot: shot.id }, "produce")) })} />;
}
