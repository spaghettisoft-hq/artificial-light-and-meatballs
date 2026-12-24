import { type ReactElement, useSyncExternalStore } from "react";
import { type Caption, type Film, lastStarting } from "../film";
import { type CardLook, cardLookOf } from "./cards/look";
import type { FilmPlayer } from "./player";

/** `unheard` shows only lines that have no voice yet, so a silent rough cut still tells the joke. */
export type CaptionMode = "unheard" | "all" | "none";

/** A caption in the brand's own type. */
export const captionFace = (look: CardLook | null | undefined): { fontFamily: string } | undefined => (look?.read ? { fontFamily: `"${look.read}", var(--alm-font-sans)` } : undefined);

/** The line being said. Rerenders when the line changes, not on every frame. */
export function CaptionLine(props: { player: FilmPlayer; mode: CaptionMode }): ReactElement | null {
  const { player, mode } = props;
  const caption = useSyncExternalStore(player.onFrame, () => captionAt(player, mode));
  const film = player.getState().film;
  if (!caption) return null;
  return (
    <p className="alm-caption" style={captionFace(film && cardLookOf(film))}>
      <span>{caption.text}</span>
    </p>
  );
}

function captionAt(player: FilmPlayer, mode: CaptionMode): Caption | undefined {
  const { film } = player.getState();
  if (!film || mode === "none") return undefined;
  const { frame } = player;
  const caption = lastStarting(film.captions, frame);
  if (!caption || frame >= caption.at + caption.frames) return undefined;
  // A card already shows its own words.
  if (lastStarting(film.segments, frame)?.picture.type === "card") return undefined;
  return mode === "all" || !isHeard(film, caption) ? caption : undefined;
}

function isHeard(film: Film, { at, frames }: Caption): boolean {
  return film.sounds.some(
    (sound) => sound.speech && sound.at < at + frames && sound.at + sound.frames > at,
  );
}
