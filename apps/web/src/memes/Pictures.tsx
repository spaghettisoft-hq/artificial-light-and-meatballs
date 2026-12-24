import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { LiveCard } from "../artboard/LiveCard";
import { type Film, filmFromCut } from "../film";
import { posterOf } from "../media";
import type { FilmPlayer } from "../player";
import { useSelect } from "../store";
import { type Meme, windowOf, withHints, writeMeme } from "./meme";
import type { Cut } from "./rounds";

/** The film of a meme, as it is or as he is changing it. The same one comes back until what it shows changes. */
export function useMemeFilm(cut: Cut, meme: Meme): Film {
  const asset = useSelect((each) => each.get("asset", meme.picture?.assetId));
  const now = JSON.stringify(writeMeme(meme, cut.data.format.fps));
  return useMemo(() => filmFromCut({ ...cut, data: { ...cut.data, ...(JSON.parse(now) as object) } }, asset ? [asset] : []), [cut.id, now, asset]);
}

/** One film on a shared player, in step with the others. */
export function Playing({ player, film }: { player: FilmPlayer; film: Film }) {
  const host = useRef<HTMLDivElement>(null);
  const deck = useRef<ReturnType<FilmPlayer["attach"]>>(undefined);
  const first = useRef(film);
  useLayoutEffect(() => {
    if (!host.current) return undefined;
    const made = player.attach(host.current, first.current, { slots: 2, ahead: 1 });
    deck.current = made;
    return () => {
      deck.current = undefined;
      player.detach(made);
    };
  }, [player]);
  useEffect(() => {
    first.current = film;
    if (deck.current) player.show(deck.current, film);
  }, [player, film]);
  return <div ref={host} className="meme-deck" />;
}

/** One that holds still, for a small place. It is drawn from the same cards. */
export function Still({ meme }: { meme: Meme }) {
  const picture = useSelect((store) => {
    const asset = store.get("asset", meme.picture?.assetId);
    return asset && posterOf(asset.data);
  });
  const sign = writeMeme(withHints(meme), 24).signs[0];
  const { fit, at } = windowOf(meme);
  return (
    <>
      {picture && <LiveCard card={{ template: "ground", text: { fit, at: `${at.x} ${at.y}` } }} files={{ background: picture }} />}
      {sign && <LiveCard card={{ template: sign.template, text: sign.text, overlay: true }} />}
    </>
  );
}
