import "./home.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fly, useArrange, visualRect } from "../motion";
import { continueSetup } from "../onboarding/setup";
import { productOf } from "../products/products";
import { runNews } from "../production/run";
import { spendingLine } from "../production/spending";
import { watchCut } from "../production/watch";
import { hasMoved } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { isTouch } from "../shell/touch";
import { Unplugged, useUnplugged } from "../shell/Unplugged";
import { same, useProjects, type Store, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { Beam } from "./Beam";
import { FilmCover } from "./FilmCover";
import { IdeaBox } from "./IdeaBox";
import { type Need, needsOf } from "./needs";

const SHOWN = 7;
/** As many as he can take in at once. The rest are one press away. */
const NEEDS_SHOWN = 5;

/** An idea, then what needs the director, then what is in production. */
export default function Home() {
  const scroll = useKeptScroll("home");
  const [lit, setLit] = useState(false);
  /** An idea that is more than a few lines has it for itself. */
  const [isPage, setPage] = useState(false);
  const projects = useProjects();
  const needs = useSelect(needsOf, same);
  const spent = useSelect((store) => spendingLine(store));
  const [playing, setPlaying] = useState<string>();
  const ready = useReadyFirst();
  const open = projects.filter(({ data }) => data.stage !== "done");
  const making = [...open.filter(({ id }) => ready.includes(id)), ...open.filter(({ id }) => !ready.includes(id))].slice(0, SHOWN);
  // Beside each other, films of several products say which one they are for.
  const isMixed = useSelect((store) => new Set(making.map((project) => productOf(store, project)?.id)).size > 1);
  const unplugged = useUnplugged();
  const store = useStore();
  // They left in the middle of it. Once it is skipped, Settings has the way back.
  const isSettingUp = useSelect((each) => each.settings.now.onboarding?.status === "open");
  const grid = useRef<HTMLDivElement>(null);
  useArrange(grid, making.map(({ id }) => id).join());

  const work = useRef<HTMLDivElement>(null);
  useMakingRoom(work, lit);

  return (
    <div className="page home" ref={scroll} data-idea={isPage ? "" : undefined}>
      <Beam lit={lit && !isPage} />
      <h1 className="sr-only">Home</h1>
      {/* On a phone the keyboard would hide half of Home each time he passes through it. */}
      <IdeaBox autoFocus={!isTouch() || !hasMoved()} onActive={setLit} onPage={setPage} />
      <div className="home-work" hidden={isPage} ref={work} data-needs={needs.length > 0 ? "" : undefined}>
        {needs.length > 0 ? <Needs needs={needs} spent={spent} /> : spent && <Spent words={spent} />}
        {unplugged && <Unplugged />}
        {isSettingUp && (
          <p className="home-setup">
            <Button look="quiet" onClick={() => continueSetup(store)}>
              Continue setup
            </Button>
          </p>
        )}
        <section className="making" aria-label="In production" ref={grid}>
          {making.map(({ id }, index) => (
            <div key={id} data-arrange={id} data-lead={index === 0 ? "" : undefined}>
              <FilmCover projectId={id} moving={index < 3} hasProduct={isMixed} isPlaying={playing === id} onPlay={(isOn) => setPlaying(isOn ? id : undefined)} />
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

function Needs({ needs, spent }: { needs: readonly Need[]; spent: string }) {
  const [isAll, setAll] = useState(false);
  const shown = isAll ? needs : needs.slice(0, NEEDS_SHOWN);
  const more = needs.length - shown.length;
  return (
    <section className="needs" aria-labelledby="needs-title">
      <h2 id="needs-title">Needs you</h2>
      <ul>
        {shown.map((need) => (
          <NeedRow key={need.id} need={need} />
        ))}
      </ul>
      {more > 0 && (
        <Button look="quiet" onClick={() => setAll(true)}>
          {more} more
        </Button>
      )}
      {spent && <Spent words={spent} />}
    </section>
  );
}

/** What he approved and what is gone, for whoever wants to know. The queue has the rest. */
const Spent = ({ words }: { words: string }) => (
  <a className="spent" href="/queue">
    {words}
  </a>
);

function NeedRow({ need }: { need: Need }) {
  const store = useStore();
  const watch = (event: React.MouseEvent) => {
    // With a key held it is a link like any other, such as to another tab.
    if (!need.cut || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    watchCut(store, need.cut.projectId, need.cut.cutId);
  };
  return (
    <li>
      <a className="need" href={need.href} onClick={watch}>
        <span className="need-picture">{need.picture && <img src={need.picture} alt="" />}</span>
        <span className="need-text">
          <strong>{need.text}</strong>
          <span>{need.about}</span>
        </span>
      </a>
    </li>
  );
}

const projects = (store: Store) => store.list("project");
const readyIn = (store: Store): string[] => projects(store).filter(({ id }) => runNews(store, id)?.isReady).map(({ id }) => id);

/**
 * The films that got ready while he was away, which come first. One that gets ready in front of him stays
 * where it is, or it would jump away under his pointer.
 */
function useReadyFirst(): readonly string[] {
  const now = useSelect(readyIn, same);
  // On a new page the studio first has to tell what happened.
  const isTold = useSelect((store) => store.status === "live" && projects(store).length > 0 && projects(store).every(({ id }) => store.hasProject(id)));
  const [found, setFound] = useState<readonly string[]>();
  const latest = useRef(now);
  useEffect(() => {
    latest.current = now;
  });
  useEffect(() => {
    if (isTold) setFound((old) => old ?? latest.current);
  }, [isTold]);
  useEffect(() => {
    const back = () => document.visibilityState === "visible" && setFound((old) => old && latest.current);
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
  return found ?? now;
}

/** When the choices under the idea come and go, the work below glides instead of jumping. */
function useMakingRoom(work: React.RefObject<HTMLElement | null>, lit: boolean): void {
  const was = useRef(lit);
  const room = useRef(0);
  useLayoutEffect(() => {
    const element = work.current;
    const options = element?.parentElement?.querySelector<HTMLElement>(".idea-options");
    if (!element || !options) return;
    // What the choices take is only known while they show.
    if (lit) room.current = options.offsetHeight + Number.parseFloat(getComputedStyle(options.parentElement ?? options).rowGap || "0");
    if (was.current === lit) return;
    was.current = lit;
    const rect = visualRect(element);
    fly(element, { ...rect, top: rect.top + (lit ? -room.current : room.current) });
  }, [work, lit]);
}
