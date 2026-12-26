import "./hold.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { stopRun } from "../../crew/jobs";
import { prefersReducedMotion } from "../../motion";
import { useCommands } from "../../shell/commands";
import { moveTo } from "../../shell/router";
import { inCorner } from "../../splicey/ground";
import { useEntity, useStore } from "../../store";
import { scenesOf } from "../../story/read";
import { useTheme } from "../../theme/theme";
import { Button } from "../../ui";
import { goOn } from "../../writers/start";
import { Ink, LANDING } from "./ink";
import { type Hold as Holding, timeIn } from "./model";
import { footWords, newsOf } from "./news";
import { lettersIn, rowsOf } from "./rows";
import { layTable, type Spot, type Table } from "./table";
import { landedIn, madeSoFar, piecesOf } from "./version";
import { placesOn } from "./places";
import { WholeTake } from "./WholeTake";
import { useNow } from "./use-now";
import { clock, SeatWords, VersionWords } from "./Words";

type Props = {
  projectId: string;
  hold: Holding;
  /** The scenes are on the page, under this. */
  isLanding: boolean;
  /** The page may be seen. */
  onShow: () => void;
  onEnd: () => void;
};

/** Longer ago than this, he comes back to it, and nothing begins again before his eyes. */
const JUST_NOW_MS = 6_000;

/**
 * While the writers and the editor work: their words, and one line of light that is the table they sit at. Once
 * the scenes are there, what was written goes to its place in the script. Nothing waits for that, and any press
 * ends it.
 */
export function Hold({ projectId, hold, isLanding, onShow, onEnd }: Props) {
  const store = useStore();
  const root = useRef<HTMLElement>(null);
  const project = useEntity("project", projectId)?.data;
  const idea = project?.idea ?? "";
  const [wide = 16, high = 9] = (project?.aspect ?? "16:9").split(":").map(Number);
  const [table, setTable] = useState<Table>();
  const [reading, setReading] = useState<string | null>(null);
  /** Where it was before the scenes came. The page under it may be laid out in another way, and nothing in here jumps. */
  const place = useRef<{ left: number; top: number; width: number; height: number }>(undefined);
  const shown = useRef(new Map<string, number>());
  const rows = useMemo(() => hold.seats.map(({ lines }) => rowsOf(lines)), [hold]);
  const version = useMemo(() => madeSoFar(hold, idea), [hold, idea]);
  const { canvas, ink } = useInk(hold.run);
  const theme = useTheme();

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    const lay = (): void => {
      const box = element.getBoundingClientRect();
      if (box.width === 0) return;
      place.current = { left: box.left, top: box.top, width: box.width, height: box.height };
      setTable(layTable(box, lensIn(), hold.seats.length));
      ink.current?.fit();
    };
    lay();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(lay);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hold.seats.length, ink]);
  useEffect(() => ink.current?.fit(), [theme, ink]);

  const isStopped = hold.state !== "going";
  const draw = useCallback(() => {
    if (!table) return;
    const seats = hold.seats.map(({ id, vendor, state, lines }, index) => ({ id, vendor, state, rows: rows[index] ?? [], shown: shown.current.get(id) ?? (state === "writing" ? 0 : lettersIn(lines)) }));
    ink.current?.show({ table, seats, isStopped, editor: hold.editor, version, cut: hold.editor?.version?.isDone ? { pieces: piecesOf(hold, version), shape: wide / high } : undefined });
  }, [table, hold, rows, version, isStopped, ink, wide, high]);
  useEffect(draw, [draw]);
  const type = useCallback(
    (id: string, letters: number) => {
      shown.current.set(id, letters);
      draw();
    },
    [draw],
  );

  const latest = useRef({ hold, idea, onShow, onEnd });
  useEffect(() => {
    latest.current = { hold, idea, onShow, onEnd };
  });
  useEffect(() => {
    if (!isLanding) return undefined;
    setReading(null);
    const now = latest.current;
    const ahead = ink.current?.land(landedIn(store, scenesOf(store, projectId), now.hold, now.idea)) ?? 0;
    const end = (): void => latest.current.onEnd();
    const timers = [
      // The page has had time to stand by then.
      setTimeout(() => {
        const page = document.querySelector<HTMLElement>(".write-page > .room-scroll");
        const strip = document.querySelector(".strip")?.getBoundingClientRect();
        const box = root.current?.getBoundingClientRect();
        if (page && box) ink.current?.aim(placesOn(page), { left: box.left, right: box.right, y: strip && strip.height > 0 ? strip.top : box.bottom });
      }, LANDING.leaves - 60 - ahead),
      setTimeout(() => latest.current.onShow(), LANDING.shows - ahead),
      setTimeout(end, LANDING.ends - ahead),
    ];
    // He wants to get on with it.
    const events = ["pointerdown", "keydown", "wheel"] as const;
    for (const event of events) window.addEventListener(event, end, { capture: true, once: true, passive: true });
    const onHidden = (): void => {
      if (document.hidden) end();
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("resize", end);
    return () => {
      for (const timer of timers) clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, end, { capture: true });
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("resize", end);
    };
  }, [isLanding, store, projectId, ink]);

  const isLive = hold.state === "going" || hold.state === "waiting";
  const [isStopping, setStopping] = useState(false);
  const stop = (): void => {
    setStopping(true);
    void stopRun(store, hold.run).finally(() => setStopping(false));
  };
  useCommands(isLive && !isLanding ? [{ id: "stop-run", title: "Stop making this", group: "Scenes", words: "cancel end writers", run: stop }] : []);
  const isMaking = hold.editor?.version !== undefined;
  const open = hold.seats.find(({ id }) => id === reading);
  return (
    <section ref={root} className="hold" aria-label="What is being written" data-landing={isLanding ? "" : undefined} data-phone={table?.isPhone ? "" : undefined} style={{ "--words": table && root.current ? `${table.words - root.current.getBoundingClientRect().top}px` : undefined, "--seats": table?.isPhone ? 1 : Math.max(1, hold.seats.length), ...(isLanding && place.current && { position: "fixed", inset: "auto", ...place.current }) }}>
      <canvas ref={canvas} className="hold-ink" aria-hidden="true" />
      {hold.editor && !isMaking && !isLanding && <EditorLine words={hold.editor.words} since={hold.editor.since} isLive={isLive} table={table} root={root.current} />}
      <div className="hold-in">
        {isMaking ? (
          <VersionWords hold={hold} />
        ) : (
          <div className="hold-seats">
            {hold.seats.map((seat) => (
              <SeatWords key={seat.vendor} seat={seat} isStopped={isStopped && hold.state !== "waiting"} onType={type} onRead={setReading} />
            ))}
          </div>
        )}
        <Foot hold={hold} isStopping={isStopping} onStop={stop} onGo={() => goOn(store, projectId)} />
      </div>
      <p className="sr-only" role="status">
        {useNews(hold)}
      </p>
      {open && <WholeTake seat={open} onClose={() => setReading(null)} />}
    </section>
  );
}

function useInk(run: string) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const ink = useRef<Ink>(undefined);
  useLayoutEffect(() => {
    if (!canvas.current) return undefined;
    const began = timeIn(run);
    const made = new Ink(canvas.current, { isNew: began !== undefined && Date.now() - began < JUST_NOW_MS, isCalm: prefersReducedMotion() });
    ink.current = made;
    made.fit();
    return () => made.dispose();
  }, [run]);
  return { canvas, ink };
}

/** The lens of the projector: in the rail, or in the bar on top of a phone. */
function lensIn(): Spot {
  const seen = (name: string): DOMRect | undefined => {
    const box = document.querySelector(name)?.getBoundingClientRect();
    return box && box.width > 0 ? box : undefined;
  };
  const rail = seen(".topbar-home") ? undefined : seen(".rail-mark svg");
  if (rail) return [rail.left + rail.width * 0.92, rail.top + rail.height * 0.67];
  const bar = seen(".topbar-home");
  return bar ? [bar.left, bar.bottom + 1] : [0, 40];
}

function EditorLine({ words, since, isLive, table, root }: { words: string; since: number | undefined; isLive: boolean; table: Table | undefined; root: HTMLElement | null }) {
  const now = useNow(isLive && since !== undefined);
  const time = isLive && since !== undefined ? now - since : 0;
  const box = root?.getBoundingClientRect();
  const [x = 0, y = 0] = table?.editor ?? [];
  // On a phone the words are under the table's end, in the middle.
  const left = !table || table.isPhone ? undefined : x - (box?.left ?? 0) + table.markSize / 2 + 12;
  return (
    <p className="hold-editor" style={{ left, top: y - (box?.top ?? 0) + 12 }}>
      {words}
      {isLive && <span className="caret" aria-hidden="true" />}
      {time > 0 && <time className="data">{clock(time)}</time>}
    </p>
  );
}

function Foot({ hold, isStopping, onStop, onGo }: { hold: Holding; isStopping: boolean; onStop: () => void; onGo: () => void }) {
  const { state, why } = hold;
  if (state === "going" || state === "waiting") {
    return (
      <footer className="hold-foot" ref={inCorner}>
        <span>{footWords(hold)}</span>
        <Drafts />
        <Button look="quiet" disabled={isStopping} onClick={onStop}>
          {isStopping ? "Stopping" : "Stop"}
        </Button>
      </footer>
    );
  }
  return (
    <footer className="hold-foot" ref={inCorner}>
      <span className={state === "failed" ? "turn-failed" : undefined}>{state === "stopped" ? "Stopped. What they wrote is still here." : (why ?? "Nothing came of it.")}</span>
      <Drafts />
      <Button look="primary" onClick={onGo}>
        {state === "stopped" ? "Go on" : "Try again"}
      </Button>
    </footer>
  );
}

/** He can keep lines and pick one himself, also after he stopped them. */
const Drafts = () => (
  <Button look="quiet" onClick={() => moveTo({ view: "pitches" })}>
    See the drafts
  </Button>
);

/** Said when it changes, and not when he comes in. */
function useNews(hold: Holding): string {
  const before = useRef(hold);
  const [news, setNews] = useState("");
  useEffect(() => {
    const fresh = newsOf(before.current, hold);
    before.current = hold;
    if (fresh) setNews(fresh);
  }, [hold]);
  return news;
}
