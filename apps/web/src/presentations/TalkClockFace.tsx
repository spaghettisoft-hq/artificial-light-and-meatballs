import { useEffect, useState } from "react";
import type { Pace } from "../film";
import { BareButton } from "../ui/Button";
import type { Talk } from "./talk";
import { useTalkState } from "./use-talk";

/** Closer than this to the plan is on time. */
const ON_TIME_SECONDS = 5;

const minutes = (seconds: number): string => {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** How long he has talked, and whether that is good news. */
export function TalkClockFace({ talk, pace }: { talk: Talk; pace: Pace }) {
  const { clicks, index, isRunning } = useTalkState(talk);
  useSeconds(isRunning);
  const { seconds, hasStarted } = talk.clock;
  const lead = talk.lead(pace);
  const isOnTime = Math.abs(lead) < ON_TIME_SECONDS;
  return (
    <div className="talk-clock" data-behind={!isOnTime && lead < 0 ? "" : undefined}>
      <BareButton type="button" className="talk-time" aria-label={isRunning ? "Stop the clock" : "Start the clock"} data-tip-keys="t" data-tip={isRunning ? "Stop the clock" : "Start the clock"} data-still={isRunning ? undefined : ""} onClick={() => talk.toggleClock()}>
        {minutes(seconds)}
      </BareButton>
      <p>
        <span>{hasStarted ? (isOnTime ? "On time" : `${minutes(Math.abs(lead))} ${lead > 0 ? "ahead" : "behind"}`) : `About ${minutes(pace.seconds)}`}</span>
        <span className="talk-place">
          {Math.min(index + 1, clicks.length)} of {clicks.length}
        </span>
      </p>
    </div>
  );
}

/** Renders again on every second of the wall clock. */
function useSeconds(active: boolean): void {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => tick((count) => count + 1), 250);
    return () => window.clearInterval(timer);
  }, [active]);
}
