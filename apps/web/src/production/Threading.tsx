import { useEffect, useRef, useState } from "react";
import { ThreadingFilm } from "../art";
import { gossipAt } from "./gossip";
import type { Standing } from "./standing";

type Running = Extract<Standing, { type: "running" }>;

/** The projector at work, for the place a take will land in. */
export function Threading({ running, size }: { running: Running; size: number }) {
  return (
    <span className="threading">
      <ThreadingFilm size={size} title={running.message} {...(running.fraction !== undefined && { progress: running.fraction })} />
    </span>
  );
}

/** One dry line from the studio. It changes every few seconds. */
export function Gossip({ id }: { id: string }) {
  const [line, setLine] = useState(() => gossipAt(id, Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setLine(gossipAt(id, Date.now())), 1000);
    return () => window.clearInterval(timer);
  }, [id]);
  return (
    <em className="gossip" key={line}>
      {line}
    </em>
  );
}

const LEAVE_MS = 420;

/** On the stage, over the still of a shot whose take is being made. It fades off the take when that lands. */
export function OnTheWay({ running }: { running: Running | undefined }) {
  const last = useRef(running);
  const [isLeaving, setLeaving] = useState(false);
  if (running) last.current = running;
  const isHere = running !== undefined;
  useEffect(() => {
    if (isHere) return undefined;
    setLeaving(true);
    const timer = window.setTimeout(() => {
      last.current = undefined;
      setLeaving(false);
    }, LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [isHere]);
  const shown = running ?? (isLeaving ? last.current : undefined);
  if (!shown) return null;
  return (
    <div className="on-the-way" data-leaving={isHere ? undefined : ""}>
      <Threading running={shown} size={150} />
      <p>
        <strong>{shown.message}</strong>
        <Gossip id={shown.take.id} />
      </p>
    </div>
  );
}
