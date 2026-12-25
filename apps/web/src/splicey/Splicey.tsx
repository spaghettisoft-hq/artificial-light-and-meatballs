import "./splicey.css";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Mascot, type SpliceyMood as Mood } from "../art";
import { useCardNote } from "../cards/keep";
import { Ink } from "../cards/Ink";
import type { Mark } from "../cards/note";
import { UNITS } from "../cards/stroke";
import { isGoing, useWork } from "../crew/jobs";
import { hasCards } from "../genui/Card";
import { ReviewProvider } from "../genui/Review";
import { type Talking, useTalking } from "../memo";
import { prefersReducedMotion } from "../motion";
import { useCommands } from "../shell/commands";
import { usePlace } from "../shell/router";
import type { Store } from "../store";
import { spliceyAnswer } from "../protocol/splicey";
import { BareButton } from "../ui/Button";
import { Bubble } from "./Bubble";
import { Caller, SPLICEY } from "./caller";
import { hostNow } from "./front";
import { Lit } from "./Lit";
import { groundNow } from "./ground";
import { listenForPictures } from "./pictures";
import { type Box, type Corner, standAt } from "./place";

export default function OnCall({ store }: { store: Store }) {
  const [caller, setCaller] = useState<Caller>();
  // Before the first paint. The key has to work the moment the page is there.
  useLayoutEffect(() => {
    const next = new Caller(store);
    setCaller(next);
    const stop = listenForPictures(next);
    return () => {
      stop();
      next.close();
    };
  }, [store]);
  // On a phone he would stand on the buttons of the question.
  const goHome = useCallback(() => caller?.leave(), [caller]);
  return caller ? <ReviewProvider onAsk={goHome}><OnScreen caller={caller} /></ReviewProvider> : null;
}

function OnScreen({ caller }: { caller: Caller }) {
  const now = useSyncExternalStore(caller.subscribe, () => caller.now);
  useCommands([{ id: "splicey", title: "Call Splicey", group: "Studio", words: "help assistant crew talk draw", run: () => caller.call() }]);
  if (now.phase === "away") {
    return <Resting onCall={() => caller.call()} />;
  }
  return <Up caller={caller} />;
}

/** His place in the corner. It is over whatever opens there too, or on a phone there would be no way to him. */
function Resting({ onCall }: { onCall: () => void }) {
  const host = useHost();
  const mark = useRef<HTMLButtonElement>(null);
  useOnTop(mark, host);
  // A film on the full screen is all there is to see.
  if (host === document.fullscreenElement) return null;
  return createPortal(
    <BareButton ref={mark} type="button" className="splicey-mark" popover={CAN_POP ? "manual" : undefined} aria-label="Call Splicey" data-tip="Call Splicey" onClick={onCall}>
      <Mascot mood="coming" size={32} />
    </BareButton>,
    host,
  );
}

/** Answered, he waits this long at least before he leaves with whatever the director does next. */
const READ_MS = 2500;
/** Nobody did anything, so he has read it. */
const LINGER_MS = 25_000;
/** About as large as he is with a few lines beside him, until that is known. */
const OWN = { w: 480, h: 250 };

/** Without it a browser would keep him hidden. There he is under a sheet, and works everywhere else. */
const CAN_POP = "showPopover" in HTMLElement.prototype;

function Up({ caller }: { caller: Caller }) {
  const now = useSyncExternalStore(caller.subscribe, () => caller.now);
  // He goes along, and what was drawn on the page before is not on this one.
  usePlace();
  const talking = useTalking(SPLICEY);
  const note = useCardNote(SPLICEY);
  const work = useWork("crew", null).find(({ id }) => id === now.turn?.jobId);
  const answer = spliceyAnswer.safeParse(work?.result).data;
  const meant = now.pointsAt ? [{ name: now.pointsAt }] : (answer?.about ?? []);
  const isOver = work !== undefined && !isGoing(work);
  const isMoved = useMoved(now.turn?.jobId);
  const drawn = caller.note(note).marks;
  const isSent = drawn.length === 0;
  const sent = isOver || isMoved ? [] : (now.turn?.marks ?? []).filter(caller.isHere);
  const marks = isSent ? sent : drawn;
  const size = useWindow();
  const host = useHost();
  const root = useRef<HTMLElement>(null);
  const self = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState<readonly Box[]>([]);
  const corner = useCorner(self, host, marks, lit, size, now.isPen, now.isPen && !now.staysUp);
  useLook(self, host, now.isPen);
  useGoingHome(caller, root, isOver && talking.phase === "off", answer !== undefined && (answer.offers.length > 0 || hasCards(answer.reply)));

  useOnTop(root, host);
  // A room that covers the window makes everything else untouchable, and he is over that too.
  useEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    const wake = () => element.inert && (element.inert = false);
    wake();
    const observer = new MutationObserver(wake);
    observer.observe(element, { attributeFilter: ["inert"] });
    return () => observer.disconnect();
  }, [host]);

  return createPortal(
    <aside ref={root} className="splicey" popover={CAN_POP ? "manual" : undefined} data-corner={corner} data-pen={now.isPen ? "" : undefined} data-held={now.isPen && !now.staysUp ? "" : undefined} role="region" aria-label="Splicey">
      {(now.isPen || marks.length > 0) && (
        <div className="splicey-ink" data-sent={isSent && !now.isPen ? "" : undefined} style={{ "--px": UNITS / size.w }}>
          <Ink marks={marks} ratio={size.w / size.h} onDraw={now.isPen ? (mark) => caller.mark(mark) : undefined} />
        </div>
      )}
      {meant.length > 0 && <Lit about={meant} onMove={setLit} />}
      <div className="splicey-stand" ref={self} style={{ "--level": talking.level.toFixed(2) }}>
        <Mascot mood={moodOf(now.phase === "near", now.isPen, talking, now.word !== undefined, now.isSending ? "thinking" : work && (isGoing(work) ? (work.status === "running" ? "working" : "thinking") : work.status === "succeeded" ? "done" : "lost"), now.turn !== undefined)} />
        {now.phase === "here" && <Bubble caller={caller} now={now} talking={talking} work={work} answer={answer} />}
      </div>
    </aside>,
    host,
  );
}

function moodOf(isNear: boolean, isPen: boolean, { phase: ear, waiting }: Talking, hasWord: boolean, work: Mood | undefined, isAsked: boolean): Mood {
  if (isNear) return "coming";
  if (ear !== "off") return isPen ? "looking" : "listening";
  if (waiting > 0) return "thinking";
  if (hasWord) return "lost";
  return work ?? (isAsked ? "thinking" : isPen ? "looking" : "listening");
}

/** In front of a sheet he has to be a part of it, or the browser lets nobody touch him. In the top layer nothing cuts him off. */
function useOnTop(self: RefObject<HTMLElement | null>, host: HTMLElement): void {
  useLayoutEffect(() => {
    const element = self.current;
    if (!element || !CAN_POP) return;
    if (element.matches(":popover-open")) element.hidePopover();
    element.showPopover();
  }, [self, host]);
}

/** Where he is in the page, which changes with what opens and closes. */
function useHost(): HTMLElement {
  const [host, setHost] = useState(hostNow);
  useLayoutEffect(() => {
    const look = () => setHost(hostNow());
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["open"] });
    document.addEventListener("fullscreenchange", look);
    // It doesn't bubble.
    document.addEventListener("toggle", look, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("fullscreenchange", look);
      document.removeEventListener("toggle", look, true);
    };
  }, []);
  return host;
}

function useWindow(): { w: number; h: number } {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const change = () => setSize(read());
    window.addEventListener("resize", change);
    return () => window.removeEventListener("resize", change);
  }, []);
  return size;
}

/** He grows while he talks, and then he may cover what was free. In another `host` he is another element. */
function useSize(self: RefObject<HTMLElement | null>, host: HTMLElement): { w: number; h: number } {
  const [size, setSize] = useState(OWN);
  useEffect(() => {
    const element = self.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => setSize({ w: element.offsetWidth, h: element.offsetHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [self, host]);
  return size;
}

/** This near to him, the pointer is on its way to something under him. */
const NEAR_PX = 60;

/** He steps aside for what the director circled, once the pen rests, and for what he talks about himself. While the director holds the key he hops away from the pointer too. */
function useCorner(self: RefObject<HTMLElement | null>, host: HTMLElement, marks: readonly Mark[], lit: readonly Box[], size: { w: number; h: number }, isPen: boolean, isHeld: boolean): Corner {
  const [pointer, setPointer] = useState<Box>();
  const [corner, setCorner] = useState<Corner>("bottom-right");
  const own = useSize(self, host);
  const drawn = marks.map(({ box: { x, y, w, h } }) => ({ x: x * size.w, y: y * size.h, w: w * size.w, h: h * size.h }));
  const wanted = standAt([...drawn, ...lit, ...(pointer ? [pointer] : [])], own, size, groundNow(), corner);
  useEffect(() => {
    if (!isHeld) return undefined;
    const follow = ({ clientX: x, clientY: y }: PointerEvent) => {
      const box = self.current?.getBoundingClientRect();
      if (!box || x < box.left - NEAR_PX || x > box.right + NEAR_PX || y < box.top - NEAR_PX || y > box.bottom + NEAR_PX) return;
      setPointer({ x: x - NEAR_PX, y: y - NEAR_PX, w: 2 * NEAR_PX, h: 2 * NEAR_PX });
    };
    window.addEventListener("pointermove", follow, { capture: true });
    return () => {
      window.removeEventListener("pointermove", follow, { capture: true });
      setPointer(undefined);
    };
  }, [self, isHeld]);
  useEffect(() => {
    const timer = setTimeout(() => setCorner(wanted), isPen && !pointer ? 350 : 0);
    return () => clearTimeout(timer);
  }, [wanted, isPen, pointer, marks.at(-1)?.points.length]);
  const was = useRef(corner);
  useLayoutEffect(() => {
    if (was.current === corner) return;
    was.current = corner;
    if (!prefersReducedMotion()) self.current?.animate?.([{ transform: "translateY(18px) scale(0.8)" }, { transform: "none" }], { duration: 170, easing: "cubic-bezier(0.2, 1.4, 0.4, 1)" });
  }, [self, corner]);
  return corner;
}

/** Whether the page has been scrolled since he was asked this. Then a mark no longer lies on what it was drawn on. */
function useMoved(jobId: string | undefined): boolean {
  const [moved, setMoved] = useState<string>();
  useEffect(() => {
    const scroll = ({ target }: Event) => target instanceof Element && target.clientHeight > 200 && target.closest(".splicey") === null && setMoved(jobId);
    document.addEventListener("scroll", scroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", scroll, { capture: true });
  }, [jobId]);
  return jobId !== undefined && moved === jobId;
}

/** His eyes are on the pointer while the director draws, without the page drawing anything again. */
function useLook(self: RefObject<HTMLElement | null>, host: HTMLElement, isOn: boolean): void {
  useEffect(() => {
    const element = self.current;
    if (!element) return undefined;
    const look = (x: number, y: number) => {
      element.style.setProperty("--look-x", x.toFixed(2));
      element.style.setProperty("--look-y", y.toFixed(2));
    };
    if (!isOn) {
      look(0, 0);
      return undefined;
    }
    const follow = ({ clientX, clientY }: PointerEvent) => {
      const box = element.querySelector(".splicey-self")?.getBoundingClientRect();
      if (!box) return;
      const [x, y] = [clientX - (box.x + box.width / 2), clientY - (box.y + box.height / 3)];
      const far = Math.max(1, Math.hypot(x, y));
      const near = Math.min(1, far / 160);
      look((x / far) * near, (y / far) * near);
    };
    window.addEventListener("pointermove", follow, { capture: true });
    return () => window.removeEventListener("pointermove", follow, { capture: true });
  }, [self, host, isOn]);
}

/** He goes by himself: with whatever the director does next once he could read it, or after a while. Something to choose stays longer. */
function useGoingHome(caller: Caller, root: RefObject<HTMLElement | null>, isDone: boolean, hasOffers: boolean): void {
  useEffect(() => {
    const isOwn = (event: Event) => event.target instanceof Node && root.current?.contains(event.target) === true;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      // It sends him home, and does not close the sheet or the page he is on.
      event.preventDefault();
      event.stopImmediatePropagation();
      caller.leave();
    };
    window.addEventListener("keydown", escape, { capture: true });
    if (!isDone) return () => window.removeEventListener("keydown", escape, { capture: true });
    const since = performance.now();
    const goOn = (event: Event) => {
      if (isOwn(event) || performance.now() - since < READ_MS || (event instanceof KeyboardEvent && ["Alt", "Meta", "Control", "Shift"].includes(event.key))) return;
      caller.leave();
    };
    window.addEventListener("pointerdown", goOn, { capture: true });
    window.addEventListener("keydown", goOn, { capture: true });
    const timer = setTimeout(() => !root.current?.matches(":hover") && !caller.now.typed.trim() && caller.leave(), hasOffers ? 4 * LINGER_MS : LINGER_MS);
    return () => {
      window.removeEventListener("keydown", escape, { capture: true });
      window.removeEventListener("pointerdown", goOn, { capture: true });
      window.removeEventListener("keydown", goOn, { capture: true });
      clearTimeout(timer);
    };
  }, [caller, root, isDone, hasOffers]);
}
