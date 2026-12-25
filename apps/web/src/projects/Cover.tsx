import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { TitleCard } from "../art";
import { useReducedMotion, useShared } from "../motion";
import { projectHref } from "../shell/router";
import { ProductMark } from "../products/Mark";
import { productOf } from "../products/products";
import { runNews } from "../production/run";
import { watchBoard } from "../production/watch";
import { same, useEntity, useSelect, useStore } from "../store";
import { formatTimecode } from "../ui";
import { BareButton } from "../ui/Button";
import { Play } from "../ui/icons";
import { Light } from "./Light";
import { pictureOf, ratioOf, type SceneFacts, STAGES, useSceneFacts } from "./film-facts";
import { is, opens } from "../ui/is";

const HOLD_MS = 5200;
/** The card drawing comes with it, and Home only needs that once there is a picture project. */
const CoverArt = lazy(() => import("../images/CoverArt"));

type CoverProps = {
  projectId: string;
  /** Plays through its scenes slowly. For the few covers that lead a page. */
  moving?: boolean;
  /** A menu at the end of the caption. */
  action?: ReactNode;
  /** Something at the start of the caption, such as a box to pick it. */
  before?: ReactNode;
  /** Names its product, for a page where films of several are side by side. */
  hasProduct?: boolean;
  /** A press picks it and doesn't open it. */
  onPick?: ((event: React.MouseEvent) => void) | undefined;
  /** Takes the picture's place, such as a cut that is playing. */
  instead?: ReactNode;
};

/**
 * A film as a moving picture. Under it is the whole film to scale, and running the pointer along
 * the picture scrubs through the scenes. A click opens the project at the scene on screen.
 */
export function Cover({ projectId, moving = false, action, before, hasProduct = false, onPick, instead }: CoverProps) {
  const store = useStore();
  const project = useEntity("project", projectId);
  const facts = useSceneFacts(projectId);
  const still = useSelect((store) => pictureOf(store, store.get("project", projectId)?.data.coverAssetId));
  const product = useSelect((store) => (hasProduct ? productOf(store, store.get("project", projectId)) : undefined));
  const news = useSelect((store) => runNews(store, projectId), same);
  const scenes = facts.filter((scene) => scene.picture);
  const [at, setAt] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const box = useRef<HTMLAnchorElement>(null);
  const share = useShared(`stage:${projectId}`, project ? ratioOf(project.data) : 16 / 9);
  const [started, setStarted] = useState(false);
  usePlaying(box, moving && !instead && !scrubbing && scenes.length > 1, () => {
    setStarted(true);
    setAt((old) => (old + 1) % scenes.length);
  });

  if (!project) return null;
  const { title, stage } = project.data;
  const scene = scenes[Math.min(at, scenes.length - 1)];
  const picture = scene?.picture ?? still;
  const length = facts.reduce((sum, each) => sum + each.frames, 0);
  const waiting = facts.length === 0;
  const href = projectHref(projectId, scene && (scrubbing || at > 0) ? { scene: scene.id } : {});

  return (
    <article
      className="cover"
      {...is("project", projectId, "", news?.text)}
      onClickCapture={(event) => {
        if (!onPick || !(event.target instanceof Element && event.target.closest("a"))) return;
        event.preventDefault();
        event.stopPropagation();
        onPick(event);
      }}
    >
      {instead ? (
        <div className="cover-picture">{instead}</div>
      ) : (
        <a
          ref={box}
          className="cover-link"
          {...opens("Opens this project")}
          href={href}
          aria-label={`${title}, ${news?.text ?? STAGES[stage]}`}
          onPointerEnter={(event) => event.pointerType === "mouse" && scenes.length > 1 && setScrubbing(true)}
          onPointerLeave={() => setScrubbing(false)}
          onPointerMove={(event) => {
            if (!scrubbing) return;
            const { left, width } = event.currentTarget.getBoundingClientRect();
            const spot = Math.max(0, Math.min(0.999, (event.clientX - left) / width));
            setAt(sceneAt(scenes, spot));
          }}
        >
          <div ref={share} className="cover-picture">
            {project.data.type === "image" ? (
              <Suspense>
                <CoverArt projectId={projectId} title={title} />
              </Suspense>
            ) : (
              <>
                {/* A tall or square film doesn't float in a black box. What is beside it is its own light. */}
                {ratioOf(project.data) < 1.7 && <Light picture={picture} />}
                <div className="cover-frame" style={{ aspectRatio: ratioOf(project.data) }}>
                  {scene ? (
                    <Pictures scenes={scenes} at={Math.min(at, scenes.length - 1)} scrubbing={scrubbing} moving={moving} started={started} />
                  ) : still ? (
                    <img src={still} alt="" />
                  ) : (
                    <TitleCard title={title} />
                  )}
                </div>
              </>
            )}
          </div>
        </a>
      )}
      <div className="cover-strip" aria-hidden="true">
        {scenes.length > 0
          ? scenes.map((each) => (
              <i key={each.id} style={{ flexGrow: each.frames }} data-current={each === scene ? "" : undefined} />
            ))
          : [<i key="unwritten" style={{ flexGrow: 1 }} />]}
      </div>
      <div className="cover-caption">
        {before}
        <h3>
          {/* The picture is the link that has a name and a place in the tab order. This is for the pointer. */}
          <a href={href} tabIndex={-1} aria-hidden="true">
            {title}
          </a>
        </h3>
        <p>
          {scrubbing && scene ? (
            <span>{scene.title}</span>
          ) : news?.isReady ? (
            <BareButton type="button" className="cover-ready" aria-label={`Watch ${title}`} onClick={() => watchBoard(store, projectId)}>
              <Play />
              {news.text}
            </BareButton>
          ) : (
            <span data-live={news ? "" : undefined}>{news?.text ?? STAGES[stage]}</span>
          )}
          {/* It gets its length while it is written. */}
          {!waiting && (!news || news.isReady) && <span className="data">{formatTimecode(length, project.data.fps)}</span>}
        </p>
        {action}
        {product && <span className="cover-product">
            <ProductMark product={product} />
            {product.name}
          </span>}
      </div>
    </article>
  );
}

/** Which scene is this far through the film. */
function sceneAt(scenes: readonly SceneFacts[], fraction: number): number {
  const total = scenes.reduce((sum, scene) => sum + scene.frames, 0);
  let left = fraction * total;
  return Math.max(
    0,
    scenes.findIndex((scene) => {
      left -= scene.frames;
      return left < 0;
    }),
  );
}

type PicturesProps = { scenes: readonly SceneFacts[]; at: number; scrubbing: boolean; moving: boolean; started: boolean };

function Pictures({ scenes, at, scrubbing, moving, started }: PicturesProps) {
  // While scrubbing, every picture is ready, so a move shows in the same frame.
  const next = (at + 1) % scenes.length;
  // The very first picture has nothing to dissolve from.
  const last = started ? (at + scenes.length - 1) % scenes.length : -1;
  return scenes.map((scene, index) => {
    const near = index === at || (moving && (index === next || index === last));
    if (!near && !scrubbing) return null;
    const role = index === at ? "on" : index === last ? "last" : "off";
    return (
      <img
        key={scene.id}
        src={scene.picture ?? ""}
        alt=""
        draggable={false}
        decoding="async"
        data-role={role}
        data-dissolve={started && moving && !scrubbing && role === "on" ? "" : undefined}
        data-drift={moving && !scrubbing && role !== "off" ? (index % 2 === 0 ? "in" : "across") : undefined}
      />
    );
  });
}

/** Ticks only while the cover is on screen and the tab is in front. */
function usePlaying(box: React.RefObject<HTMLElement | null>, playing: boolean, step: () => void): void {
  const reduced = useReducedMotion();
  const latest = useRef(step);
  useEffect(() => {
    latest.current = step;
  });
  useEffect(() => {
    const element = box.current;
    if (!playing || reduced || !element || typeof IntersectionObserver === "undefined") return undefined;
    let visible = false;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
    });
    observer.observe(element);
    const timer = window.setInterval(() => {
      if (visible && document.visibilityState === "visible") latest.current();
    }, HOLD_MS);
    return () => {
      observer.disconnect();
      window.clearInterval(timer);
    };
  }, [box, playing, reduced]);
}
