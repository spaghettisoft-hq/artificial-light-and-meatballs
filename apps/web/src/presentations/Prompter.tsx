import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { type Click, plainName } from "../film";
import { observeSize } from "../player/observe-size";
import { useSelect } from "../store";
import { Scroller } from "./scroller";
import type { Settings } from "./settings";
import type { Talk } from "./talk";

/** A finger that moves less than this is pressing. */
const SWIPE_PX = 8;

type PrompterProps = {
  talk: Talk;
  clicks: readonly Click[];
  settings: Settings;
  /** Seconds each slide should take, for rolling. */
  seconds: (index: number) => number;
  scroller: React.RefObject<Scroller | null>;
  onPick: (index: number) => void;
};

/** His words, big enough to read across a room. The slide that is up is bright, and the rest wait in the dark. */
export function Prompter({ talk, clicks, settings, seconds, scroller, onPick }: PrompterProps) {
  const page = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const { size, rolls } = settings;
  const pace = useRef(seconds);
  const swipe = useRef<{ id: number; y: number; isMoving: boolean } | null>(null);
  useLayoutEffect(() => {
    pace.current = seconds;
  });

  useLayoutEffect(() => {
    if (!page.current || !words.current) return undefined;
    const made = new Scroller(page.current, words.current);
    scroller.current = made;
    const follow = () => made.show(talk.getState().index);
    made.show(talk.getState().index);
    const stop = talk.subscribe(follow);
    const unwatch = observeSize(page.current, () => made.setBlocks());
    return () => {
      stop();
      unwatch();
      made.dispose();
      scroller.current = null;
    };
  }, [talk, scroller]);

  // Before the frame is drawn, so other words or another size never show in the wrong place.
  useLayoutEffect(() => scroller.current?.setBlocks(), [scroller, clicks, size]);

  useEffect(() => {
    if (!rolls) return undefined;
    let index = -1;
    const roll = () => {
      const now = talk.getState().index;
      if (now === index) return;
      index = now;
      scroller.current?.roll(pace.current(now));
    };
    roll();
    const stop = talk.subscribe(roll);
    const made = scroller.current;
    return () => {
      stop();
      made?.roll(null);
    };
  }, [talk, rolls, scroller, clicks, size, seconds]);

  const speakers = useMemo(() => new Set(clicks.flatMap(({ beats }) => beats.map(({ speaker }) => plainName(speaker ?? "")))), [clicks]);
  return (
    <div
      className="prompter"
      ref={page}
      onWheel={(event) => scroller.current?.push(event.deltaY, false)}
      onPointerDown={(event) => {
        if (event.pointerType === "touch") swipe.current = { id: event.pointerId, y: event.clientY, isMoving: false };
      }}
      onPointerMove={(event) => {
        const { current } = swipe;
        if (current?.id !== event.pointerId) return;
        if (!current.isMoving && Math.abs(event.clientY - current.y) < SWIPE_PX) return;
        current.isMoving = true;
        scroller.current?.push(current.y - event.clientY, false);
        current.y = event.clientY;
      }}
      onPointerCancel={() => (swipe.current = null)}
      onClickCapture={(event) => {
        // The end of a swipe is not a press on the slide under it.
        if (swipe.current?.isMoving) event.stopPropagation();
        swipe.current = null;
      }}
      style={{ "--words": `${size}px` }}
    >
      <div className="prompter-words" ref={words}>
        {clicks.map((click, index) => (
          <Block key={click.id} click={click} isFirst={clicks[index - 1]?.sceneId !== click.sceneId} names={speakers.size > 1} index={index} onPick={onPick} />
        ))}
      </div>
    </div>
  );
}

type BlockProps = { click: Click; isFirst: boolean; names: boolean; index: number; onPick: (index: number) => void };

const Block = memo(function Block({ click, isFirst, names, index, onPick }: BlockProps) {
  const title = useSelect((store) => store.get("scene", click.sceneId)?.data.title ?? "");
  const actions = useSelect((store) => click.beats.map(({ id }) => store.get("beat", id)?.data.action ?? ""));
  return (
    <section data-click="next" onClick={() => onPick(index)}>
      {isFirst && title && <h2>{title}</h2>}
      {click.beats.map(({ id, line, speaker }, at) => (
        <div key={id} data-on-screen={plainName(speaker ?? "") === "on screen" ? "" : undefined}>
          {actions[at] && <p className="prompter-action">{actions[at]}</p>}
          {names && speaker && <p className="prompter-speaker">{speaker}</p>}
          {line && <p>{line}</p>}
        </div>
      ))}
      {click.beats.every(({ line }) => !line.trim()) && <p className="prompter-action">Nothing to say. Let them look.</p>}
    </section>
  );
});
