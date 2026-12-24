import { useEffect, useRef } from "react";
import { segmentAt } from "../film";
import { type FilmPlayer, useDeck, usePlayerState } from "../player";
import type { FramePreview } from "../player/player";
import type { Talk, TalkState } from "./talk";
import { useTalkState } from "./use-talk";

/** What the audience sees now, and what the next click brings. */
export function Pictures({ talk }: { talk: Talk }) {
  const state = useTalkState(talk);
  return (
    <div className="talk-pictures">
      <Now player={talk.player} black={state.black} />
      <Next talk={talk} state={state} />
    </div>
  );
}

export function Now({ player, black }: { player: FilmPlayer; black: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const { film } = usePlayerState(player);
  useDeck(player, host);
  return (
    <figure className="talk-now" aria-label="On screen now" data-black={black ? "" : undefined} style={{ "--ratio": film ? film.width / film.height : 16 / 9 }}>
      <div ref={host} />
      {black && <figcaption>Black</figcaption>}
    </figure>
  );
}

function Next({ talk, state: { clicks, index } }: { talk: Talk; state: TalkState }) {
  const host = useRef<HTMLDivElement>(null);
  const preview = useRef<FramePreview>(undefined);
  const next = clicks[index + 1];
  useEffect(() => {
    if (!host.current) return undefined;
    const made = talk.player.preview(host.current);
    preview.current = made;
    return () => made.dispose();
  }, [talk]);
  // A second in, because words are still coming in on the first frame. A clip shows how it starts.
  useEffect(() => {
    const { film } = talk.player.getState();
    if (!next || !film) return;
    const isClip = segmentAt(film, next.at)?.picture.type === "video";
    preview.current?.show(isClip ? next.at : next.at + Math.min(next.frames - 1, Math.round(film.fps)));
  }, [talk, next]);
  return (
    <figure className="talk-next" aria-label="Next slide">
      <div ref={host} hidden={!next} />
      {!next && <figcaption>That is the last one</figcaption>}
    </figure>
  );
}
